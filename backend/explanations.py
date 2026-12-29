"""Plain-language, responsible explanation builder for MinervaAI reports."""

from __future__ import annotations

from typing import Dict, List


COMMON_LIMITATIONS: List[str] = [
    "This result is an automated estimate and does NOT prove whether an image is genuine or AI-generated.",
    "The initial detector is designed for AI-generated image likelihood — it is NOT a universal detector for face swaps, video deepfakes, or conventional photo editing.",
    "Heavy compression, screenshots, resizing, filters, or unfamiliar image generators can increase false positives or false negatives.",
    "Model scores should not be used alone for legal, disciplinary, financial, or reputational decisions.",
]


def build_interpretation(
    label: str,
    score: float,
    threshold: float,
    is_simulated: bool,
) -> Dict[str, object]:
    """Return non-technical explanation, uncertainty framing, and next steps."""
    pct = round(score * 100, 1)

    if label == "ai_generated_estimate":
        if score >= 0.85:
            headline = "Stronger signals associated with AI-generated imagery"
            explanation = (
                f"The model returned an output score of {score:.3f} ({pct}%), which is well above "
                f"the decision threshold of {threshold:.2f}. In this model's output space, higher "
                "values indicate patterns more similar to AI-generated images seen during training. "
                "Even high scores can be wrong — especially on heavily edited, filtered, or "
                "compressed photographs."
            )
            confidence_band = "higher_estimate"
        else:
            headline = "Moderate signals associated with AI-generated imagery"
            explanation = (
                f"The model returned an output score of {score:.3f} ({pct}%), which is above the "
                f"decision threshold of {threshold:.2f}, though not near the extreme end. "
                "This should be treated as an uncertain indicator rather than a conclusion."
            )
            confidence_band = "borderline_ai"
        next_steps = [
            "Check where the image originally appeared (reverse image search or the source account).",
            "Look for original context: date, creator, camera metadata if available, or corroborating sources.",
            "If the image involves suspected impersonation or misuse of your identity, save notes and URLs privately before reporting to the platform.",
            "Do not accuse anyone based solely on an automated detector score.",
        ]
    else:
        if score <= 0.15:
            headline = "Fewer signals associated with AI-generated imagery"
            explanation = (
                f"The model returned an output score of {score:.3f} ({pct}%), which is well below "
                f"the decision threshold of {threshold:.2f}. This means the detector did not find "
                "strong patterns typical of AI-generated images it was trained on. It does NOT "
                "guarantee the image is authentic or unedited."
            )
            confidence_band = "lower_estimate"
        else:
            headline = "Borderline — inconclusive result"
            explanation = (
                f"The model returned an output score of {score:.3f} ({pct}%), which is below the "
                f"decision threshold of {threshold:.2f} but still in a gray zone. Treat this "
                "finding as inconclusive and rely on additional verification."
            )
            confidence_band = "borderline_real"
        next_steps = [
            "Remember that a low score does not prove authenticity — newer generators or manual edits can evade detection.",
            "Verify the sender, website, and surrounding context independently.",
            "If something feels misleading or harmful, consider checking trusted reporting channels or fact-checking sources.",
        ]

    limitations = list(COMMON_LIMITATIONS)
    if is_simulated:
        limitations.insert(
            0,
            "SIMULATED PREVIEW: No live ML model was executed for this response. "
            "This output is deterministic sample data for UI/workflow testing only.",
        )

    return {
        "headline": headline,
        "confidence_band": confidence_band,
        "summary": explanation,
        "limitations": limitations,
        "next_steps": next_steps,
        "score_semantics": (
            "Model-reported AI-generated likelihood score in [0.0, 1.0]. "
            "Not a calibrated forensic probability that the image is fake."
            if not is_simulated
            else "Simulated preview score in [0.0, 1.0] computed deterministically for workflow testing — not a real model prediction."
        ),
    }
