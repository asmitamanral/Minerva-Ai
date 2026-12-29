"""MinervaAI Custom Scam / Phishing Message Classifier Trainer.

Trains a compact (~250 MB) DistilBERT classifier on a free Google Colab T4 GPU
in ~5-10 minutes using labeled CSV data (`text,label` where 0=benign, 1=scam).
The resulting model runs in <100 ms on a normal laptop CPU inside MinervaAI.

Quick Colab usage:
    !pip install -q transformers datasets accelerate scikit-learn
    !python train_scam_classifier.py --csv scam_dataset.csv --out ./minerva_scam_model
"""

from __future__ import annotations

import argparse
import csv
from pathlib import Path
from typing import List, Tuple

import torch
from torch.utils.data import Dataset
from transformers import (
    AutoModelForSequenceClassification,
    AutoTokenizer,
    Trainer,
    TrainingArguments,
)

BASE_MODEL = "distilbert-base-multilingual-cased"  # Handles English + Hindi/Hinglish!


class SimpleTextDataset(Dataset):
    def __init__(self, encodings, labels: List[int]):
        self.encodings = encodings
        self.labels = labels

    def __len__(self) -> int:
        return len(self.labels)

    def __getitem__(self, idx: int):
        item = {k: torch.tensor(v[idx]) for k, v in self.encodings.items()}
        item["labels"] = torch.tensor(self.labels[idx])
        return item


def load_csv(path: Path) -> Tuple[List[str], List[int]]:
    texts, labels = [], []
    with path.open("r", encoding="utf-8", errors="replace") as f:
        reader = csv.DictReader(f)
        for row in reader:
            txt = (row.get("text") or "").strip()
            lbl = row.get("label", "").strip()
            if txt and lbl in {"0", "1"}:
                texts.append(txt)
                labels.append(int(lbl))
    return texts, labels


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--csv", required=True, help="CSV file with columns: text,label (0=benign, 1=scam)")
    ap.add_argument("--out", default="./minerva_scam_model")
    ap.add_argument("--epochs", type=int, default=3)
    ap.add_argument("--batch-size", type=int, default=16)
    args = ap.parse_args()

    texts, labels = load_csv(Path(args.csv))
    if len(texts) < 20:
        raise SystemExit("Need at least 20 labeled rows in CSV (recommend 1,000+ for real generalization).")

    split = int(len(texts) * 0.8)
    train_x, val_x = texts[:split], texts[split:]
    train_y, val_y = labels[:split], labels[split:]

    tokenizer = AutoTokenizer.from_pretrained(BASE_MODEL)
    tr_enc = tokenizer(train_x, truncation=True, padding=True, max_length=256)
    va_enc = tokenizer(val_x, truncation=True, padding=True, max_length=256)

    model = AutoModelForSequenceClassification.from_pretrained(
        BASE_MODEL,
        num_labels=2,
        id2label={0: "benign", 1: "scam_indicator"},
        label2id={"benign": 0, "scam_indicator": 1},
    )

    targs = TrainingArguments(
        output_dir=args.out,
        num_train_epochs=args.epochs,
        per_device_train_batch_size=args.batch_size,
        per_device_eval_batch_size=args.batch_size,
        eval_strategy="epoch",
        save_strategy="epoch",
        load_best_model_at_end=True,
        logging_steps=20,
        report_to="none",
    )

    trainer = Trainer(
        model=model,
        args=targs,
        train_dataset=SimpleTextDataset(tr_enc, train_y),
        eval_dataset=SimpleTextDataset(va_enc, val_y),
    )
    trainer.train()
    trainer.save_model(args.out)
    tokenizer.save_pretrained(args.out)
    print(f"Saved fine-tuned multilingual scam classifier -> {args.out}")


if __name__ == "__main__":
    main()
