/* MinervaAI — Digital Trust & Identity Protection Platform */
(() => {
  const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
  const ALLOWED_EXT = /\.(jpe?g|png|webp)$/i;
  const GAUGE_CIRCUMFERENCE = 2 * Math.PI * 56;
  const STORAGE_REPORTS = "minervaai_reports_v1";
  const STORAGE_INCIDENTS = "minervaai_incidents_v1";
  const STORAGE_READINESS = "minervaai_readiness_v1";
  const MAX_LOCAL_REPORTS = 100;

  const READINESS_ITEMS = [
    { id: "email", title: "Primary Email", desc: "2FA enabled & recovery reviewed" },
    { id: "social", title: "Social Accounts", desc: "Checked for impersonation clones" },
    { id: "photos", title: "Public Photos", desc: "Privacy limits reviewed" },
    { id: "phone", title: "Phone / SIM", desc: "Carrier PIN / lock verified" },
    { id: "brand", title: "Name / Brand", desc: "Checked handles & domains" },
    { id: "backup", title: "Recovery Keys", desc: "Stored offline securely" },
  ];

  const state = {
    selectedFile: null,
    previewObjectUrl: null,
    lastReport: null,
    health: null,
    limits: {
      maxFileSizeBytes: 5 * 1024 * 1024,
      maxFileSizeMb: 5,
      maxImagePixels: 20_000_000,
      maxMegapixels: 20,
    },
    isAnalyzing: false,
    reports: [],
    incidents: [],
  };

  const $ = (id) => document.getElementById(id);

  const views = {
    landing: $("view-landing"),
    detect: $("view-detect"),
    forensics: $("view-forensics"),
    academy: $("view-academy"),
    lesson: $("view-lesson"),
    financial: $("view-financial"),
    legal: $("view-legal"),
    history: $("view-history"),
    protect: $("view-protect"),
    settings: $("view-settings"),
    result: $("view-result"),
  };

  /* ==================== Local Storage Helpers (Metadata Only) ==================== */
  function loadJsonStorage(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : fallback;
    } catch {
      return fallback;
    }
  }

  function saveJsonStorage(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      showToast("Local browser storage is full or unavailable.");
    }
    if ((key === STORAGE_INCIDENTS || key === STORAGE_REPORTS) && state.firebaseUser && window.MinervaFirebase?.saveVault) {
      window.MinervaFirebase.saveVault(state.firebaseUser.uid, state.incidents, state.reports).catch(() => {});
    }
  }

  function getReadinessCount() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_READINESS) || "[]");
      return Array.isArray(raw) ? raw.length : 0;
    } catch {
      return 0;
    }
  }

  function updateCounters() {
    const rNum = state.reports.length;
    const iNum = state.incidents.length;
    const readyNum = getReadinessCount();
    const rCount = String(rNum);
    const iCount = String(iNum);

    if ($("nav-history-count")) $("nav-history-count").textContent = rCount;
    if ($("nav-incident-count")) $("nav-incident-count").textContent = iCount;
    if ($("stat-scans")) $("stat-scans").textContent = rCount;
    if ($("stat-incidents")) $("stat-incidents").textContent = iCount;
    if ($("set-report-count")) $("set-report-count").textContent = rCount;
    if ($("set-incident-count")) $("set-incident-count").textContent = iCount;

    // Live telemetry inside the unified 3D pillar cards
    if ($("card-history-status")) {
      $("card-history-status").textContent = `${rNum} ${rNum === 1 ? "REPORT" : "REPORTS"}`;
    }
    if ($("card-history-latest")) {
      const latest = state.reports[0];
      $("card-history-latest").textContent = latest
        ? `LATEST ${Number(latest.score).toFixed(3)}`
        : "NO SCANS YET";
    }
    if ($("card-vault-status")) {
      $("card-vault-status").textContent = `${readyNum}/${READINESS_ITEMS.length} READY`;
    }
    if ($("card-vault-cases")) {
      const openCount = state.incidents.filter((x) => x.status !== "Resolved").length;
      $("card-vault-cases").textContent = `${openCount} OPEN ${openCount === 1 ? "CASE" : "CASES"}`;
    }
  }

  function saveReportToHistory(report) {
    // Store metadata only — never raw image bytes.
    state.reports.unshift(report);
    if (state.reports.length > MAX_LOCAL_REPORTS) {
      state.reports = state.reports.slice(0, MAX_LOCAL_REPORTS);
    }
    saveJsonStorage(STORAGE_REPORTS, state.reports);
    updateCounters();
  }

  /* ==================== Toast & Navigation ==================== */
  let toastTimer = null;
  function showToast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2400);
  }

  /* ==================== Shutter Wipe + Scramble Transitions ==================== */
  const SCRAMBLE_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/#*_";
  function scrambleText(el, finalText, duration = 340) {
    if (!el || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      if (el) el.textContent = finalText;
      return;
    }
    const start = performance.now();
    function step(now) {
      const p = Math.min(1, (now - start) / duration);
      const revealed = Math.floor(p * finalText.length);
      let out = "";
      for (let i = 0; i < finalText.length; i++) {
        const ch = finalText[i];
        if (ch === " " || i < revealed) out += ch;
        else out += SCRAMBLE_CHARS[Math.floor(Math.random() * SCRAMBLE_CHARS.length)];
      }
      el.textContent = out;
      if (p < 1) requestAnimationFrame(step);
      else el.textContent = finalText;
    }
    requestAnimationFrame(step);
  }

  let shutterTimer = null;
  function showView(name, skipShutter = false) {
    if (!views[name]) name = "landing";
    const shutter = $("view-shutter");
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const swap = () => {
      Object.entries(views).forEach(([key, el]) => {
        const active = key === name;
        el.hidden = !active;
        el.classList.toggle("active", active);
      });
      document.querySelectorAll(".nav-link").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.view === name);
      });
      if (name === "history") renderHistory();
      if (name === "protect") renderIncidents();
      if (name === "settings") updateCounters();
      if (name === "academy") {
        renderAcademyLessons();
        requestAnimationFrame(drawAcademyCharts);
      }
      if (name !== "lesson" && typeof stopLessonPlayer === "function") {
        stopLessonPlayer();
      }

      const heading = views[name].querySelector(".scramble-heading");
      if (heading) {
        if (!heading.dataset.orig) heading.dataset.orig = heading.textContent.trim();
        scrambleText(heading, heading.dataset.orig, 360);
      }
      window.scrollTo({ top: 0, behavior: "auto" });
    };

    if (skipShutter || !shutter || reduced) {
      swap();
      return;
    }
    shutter.classList.remove("active");
    void shutter.offsetWidth;
    shutter.classList.add("active");
    clearTimeout(shutterTimer);
    shutterTimer = setTimeout(swap, 175);
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function downloadJson(filename, data) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  /* ==================== Theme Switcher (Cyber / Paper) ==================== */
  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    $("theme-icon").textContent = theme === "dark" ? "[ CYBER ]" : "[ PAPER ]";
    try { localStorage.setItem("minervaai-theme", theme); } catch {}
  }

  function toggleTheme() {
    const current = document.documentElement.getAttribute("data-theme") || "dark";
    const next = current === "dark" ? "light" : "dark";
    applyTheme(next);
    showToast(next === "dark" ? "CYBER VOID // #030208" : "PAPER ARCHIVE // #EFEFEB");
  }

  /* ==================== Spotlight Cursor Glow ==================== */
  document.addEventListener("pointermove", (e) => {
    const card = e.target.closest?.(".spotlight");
    if (!card) return;
    const rect = card.getBoundingClientRect();
    card.style.setProperty("--mx", `${e.clientX - rect.left}px`);
    card.style.setProperty("--my", `${e.clientY - rect.top}px`);
  });

  /* ==================== Live Spiraling Identity Protection Overlay ==================== */
  function initTrustCanvas() {
    const canvas = $("trust-canvas");
    const portraitImg = $("hero-portrait-img");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const coordsEl = $("canvas-coords");

    let width = 600;
    let height = 440;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    function resize() {
      const rect = canvas.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        width = rect.width;
        height = rect.height;
      }
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    resize();
    window.addEventListener("resize", resize);

    let targetX = 0;
    let targetY = 0;
    let curX = 0;
    let curY = 0;
    let time = 0;

    canvas.addEventListener("pointermove", (e) => {
      const rect = canvas.getBoundingClientRect();
      const nx = (e.clientX - rect.left) / rect.width - 0.5;
      const ny = (e.clientY - rect.top) / rect.height - 0.5;
      targetX = nx;
      targetY = ny;
      if (coordsEl) {
        coordsEl.textContent = `SYNC ${nx >= 0 ? "+" : ""}${(nx * 18).toFixed(0)}° / ${ny >= 0 ? "+" : ""}${(ny * 12).toFixed(0)}°`;
      }
    });
    canvas.addEventListener("pointerleave", () => {
      targetX = 0;
      targetY = 0;
      if (coordsEl) coordsEl.textContent = "SPIRAL // SYNC";
    });

    // Live spiraling energy ribbons orbiting around the face (never obscuring the eyes)
    const orbits = [
      { rx: 0.41, ry: 0.145, tilt: -0.34, speed: 0.55, color: "#00f0ff", phase: 0.2 },
      { rx: 0.44, ry: 0.16,  tilt:  0.30, speed: -0.44, color: "#ff2a9d", phase: 1.9 },
      { rx: 0.37, ry: 0.19,  tilt:  0.88, speed: 0.38, color: "#7dd3fc", phase: 3.4 },
      { rx: 0.46, ry: 0.13,  tilt: -0.78, speed: -0.32, color: "#c084fc", phase: 5.0 },
    ];

    const dust = Array.from({ length: 28 }, (_, i) => ({
      orbitIdx: i % orbits.length,
      offset: (i / 28) * Math.PI * 2,
      size: 1.1 + (i % 3) * 0.7,
    }));

    function frame() {
      time += 0.015;
      curX += (targetX - curX) * 0.08;
      curY += (targetY - curY) * 0.08;

      // Subtle parallax on the underlying portrait
      if (portraitImg) {
        portraitImg.style.transform = `scale(1.05) translate3d(${(-curX * 14).toFixed(1)}px, ${(-curY * 10).toFixed(1)}px, 0)`;
      }

      ctx.clearRect(0, 0, width, height);
      const cx = width / 2 + curX * 18;
      const cy = height * 0.47 + curY * 12;

      // Draw translucent rotating spiral arcs & chasing energy beads
      orbits.forEach((o, idx) => {
        const rx = width * o.rx;
        const ry = height * o.ry;
        const rot = o.tilt + Math.sin(time * 0.45 + idx) * 0.06;

        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(rot);

        // Full whisper-thin orbital ring
        ctx.beginPath();
        ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
        ctx.strokeStyle = o.color;
        ctx.globalAlpha = 0.22;
        ctx.lineWidth = 1;
        ctx.stroke();

        // Bright sweeping spiral arc segment
        const arcStart = time * o.speed * 1.4 + o.phase;
        const arcLen = Math.PI * 0.72;
        ctx.beginPath();
        ctx.ellipse(0, 0, rx, ry, 0, arcStart, arcStart + arcLen);
        ctx.strokeStyle = o.color;
        ctx.globalAlpha = 0.85;
        ctx.lineWidth = 1.9;
        ctx.shadowColor = o.color;
        ctx.shadowBlur = 14;
        ctx.stroke();
        ctx.shadowBlur = 0;

        // Leading energy bead
        const bx = Math.cos(arcStart + arcLen) * rx;
        const by = Math.sin(arcStart + arcLen) * ry;
        ctx.globalAlpha = 1;
        ctx.fillStyle = "#ffffff";
        ctx.shadowColor = o.color;
        ctx.shadowBlur = 16;
        ctx.beginPath();
        ctx.arc(bx, by, 2.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;

        ctx.restore();
      });

      // Floating light-dust particles riding along the spirals
      dust.forEach((d) => {
        const o = orbits[d.orbitIdx];
        const rx = width * o.rx;
        const ry = height * o.ry;
        const rot = o.tilt + Math.sin(time * 0.45 + d.orbitIdx) * 0.06;
        const a = d.offset + time * o.speed * 0.85;
        const lx = Math.cos(a) * rx;
        const ly = Math.sin(a) * ry;
        const px = cx + lx * Math.cos(rot) - ly * Math.sin(rot);
        const py = cy + lx * Math.sin(rot) + ly * Math.cos(rot);
        ctx.fillStyle = o.color;
        ctx.globalAlpha = 0.52 + Math.sin(time * 2 + d.offset) * 0.25;
        ctx.beginPath();
        ctx.arc(px, py, d.size, 0, Math.PI * 2);
        ctx.fill();
      });
      ctx.globalAlpha = 1;

      // Delicate side leader callout (kept well clear of the face)
      const anchorX = Math.min(width - 140, cx + width * 0.23);
      const anchorY = cy - height * 0.14;
      const endX = Math.min(width - 16, anchorX + 86);
      ctx.strokeStyle = "rgba(0, 240, 255, 0.72)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(anchorX, anchorY, 2.5, 0, Math.PI * 2);
      ctx.moveTo(anchorX, anchorY);
      ctx.lineTo(anchorX + 18, anchorY - 18);
      ctx.lineTo(endX, anchorY - 18);
      ctx.stroke();

      ctx.font = "700 9px 'JetBrains Mono', ui-monospace, monospace";
      ctx.fillStyle = "#00f0ff";
      ctx.fillText("SHIELD // SYNC", anchorX + 20, anchorY - 23);

      // Subtle cyber-circuit PCB margin traces & blinking telemetry blocks (Image 1 & 2 inspired)
      ctx.save();
      ctx.lineWidth = 0.85;
      // Horizontal crosshair dot axis across lower third (clear of eyes)
      const axisY = cy + height * 0.26;
      ctx.strokeStyle = "rgba(255, 42, 157, 0.26)";
      ctx.setLineDash([2, 6]);
      ctx.beginPath();
      ctx.moveTo(12, axisY);
      ctx.lineTo(width - 12, axisY);
      ctx.stroke();
      ctx.setLineDash([]);

      // Left margin orthogonal circuit traces + glowing blocks
      const pulse = 0.45 + Math.sin(time * 2.6) * 0.35;
      ctx.strokeStyle = "rgba(0, 240, 255, 0.34)";
      ctx.beginPath();
      ctx.moveTo(14, cy - 92); ctx.lineTo(54, cy - 92); ctx.lineTo(72, cy - 74); ctx.lineTo(96, cy - 74);
      ctx.moveTo(14, cy + 56); ctx.lineTo(42, cy + 56); ctx.lineTo(56, cy + 42); ctx.lineTo(84, cy + 42);
      ctx.stroke();
      ctx.fillStyle = `rgba(0, 240, 255, ${pulse.toFixed(2)})`;
      ctx.fillRect(14, cy - 42, 6, 22);
      ctx.fillStyle = `rgba(255, 42, 157, ${(1 - pulse * 0.5).toFixed(2)})`;
      ctx.fillRect(24, cy - 26, 4, 14);
      ctx.fillRect(46, cy + 72, 14, 4);

      // Right margin orthogonal circuit traces + target circle
      ctx.strokeStyle = "rgba(255, 42, 157, 0.34)";
      ctx.beginPath();
      ctx.moveTo(width - 14, cy + 28); ctx.lineTo(width - 54, cy + 28); ctx.lineTo(width - 70, cy + 44); ctx.lineTo(width - 96, cy + 44);
      ctx.moveTo(width - 14, cy - 68); ctx.lineTo(width - 42, cy - 68); ctx.lineTo(width - 52, cy - 58);
      ctx.stroke();
      ctx.fillStyle = `rgba(255, 42, 157, ${pulse.toFixed(2)})`;
      ctx.fillRect(width - 20, cy - 18, 6, 26);
      ctx.fillStyle = `rgba(0, 240, 255, ${(1 - pulse * 0.4).toFixed(2)})`;
      ctx.fillRect(width - 30, cy - 4, 4, 12);
      ctx.beginPath();
      ctx.arc(width - 52, cy - 58, 6.5, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(255, 42, 157, 0.55)";
      ctx.stroke();
      ctx.restore();

      requestAnimationFrame(frame);
    }

    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      requestAnimationFrame(frame);
    } else {
      frame();
    }
  }

  /* ==================== Interactive Score Explorer + Halftone Dot-Matrix ==================== */
  function initScoreExplorer() {
    const slider = $("explorer-slider");
    const badge = $("explorer-score-badge");
    const tag = $("explorer-tag");
    const desc = $("explorer-desc");
    const matCanvas = $("matrix-canvas");
    const matCtx = matCanvas ? matCanvas.getContext("2d") : null;
    if (!slider) return;

    function drawDotMatrix(val) {
      if (!matCtx || !matCanvas) return;
      const w = matCanvas.width;
      const h = matCanvas.height;
      matCtx.clearRect(0, 0, w, h);
      const cols = 30;
      const rows = 9;
      const gx = w / cols;
      const gy = h / rows;
      const now = performance.now() * 0.003;

      for (let c = 0; c < cols; c++) {
        const nx = c / (cols - 1);
        const wave = Math.sin(nx * Math.PI * 2.5 + now) * 0.35 + 0.5;
        const energy = Math.max(0.08, Math.min(1, wave * (0.35 + val * 0.95)));
        for (let r = 0; r < rows; r++) {
          const distCenter = Math.abs(r / (rows - 1) - 0.5) * 2;
          if (distCenter > energy + 0.1) continue;
          const intensity = Math.max(0.15, 1 - distCenter / (energy + 0.15));
          const sz = 1.6 + intensity * 3.0;
          const px = c * gx + gx * 0.5 - sz / 2;
          const py = r * gy + gy * 0.5 - sz / 2;
          // Shift color cyan -> violet -> hot pink/magenta with score
          const rr = Math.round(val * 255);
          const gg = Math.round((1 - val) * 240 + val * 42);
          const bb = Math.round((1 - val) * 255 + val * 157);
          matCtx.fillStyle = `rgba(${rr}, ${gg}, ${bb}, ${(0.28 + intensity * 0.72).toFixed(2)})`;
          matCtx.fillRect(px, py, sz, sz);
        }
      }
    }

    function update() {
      const val = Number(slider.value) / 100;
      badge.textContent = val.toFixed(3);
      const disc = $("holo-disc");
      if (disc) {
        const dur = (11 - val * 8.5).toFixed(2);
        disc.style.animationDuration = `${dur}s`;
        disc.style.filter = `hue-rotate(${Math.round(val * 120)}deg)`;
      }
      drawDotMatrix(val);
      if (val >= 0.85) {
        tag.textContent = "Higher AI-Signal Estimate";
        tag.style.color = "var(--amber)";
        desc.textContent = `At ${val.toFixed(3)}, patterns strongly resemble AI-generated imagery seen during training. Still verify context — heavy filters or compression can trigger false positives.`;
      } else if (val >= 0.5) {
        tag.textContent = "Moderate / Uncertain Estimate";
        tag.style.color = "var(--amber)";
        desc.textContent = `At ${val.toFixed(3)}, the score sits above the 0.50 threshold but inside a caution zone. Do not treat this alone as proof.`;
      } else if (val >= 0.16) {
        tag.textContent = "Borderline / Inconclusive";
        tag.style.color = "var(--primary)";
        desc.textContent = `At ${val.toFixed(3)}, the score sits below 0.50 yet remains inconclusive. Rely on original source context and independent verification.`;
      } else {
        tag.textContent = "Lower AI-Signal Estimate";
        tag.style.color = "var(--teal)";
        desc.textContent = `At ${val.toFixed(3)}, the detector found few patterns associated with AI generation. Remember: a low score does NOT guarantee authenticity.`;
      }
    }
    slider.addEventListener("input", update);
    update();
    if (matCtx && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const animateMatrix = () => {
        drawDotMatrix(Number(slider.value) / 100);
        requestAnimationFrame(animateMatrix);
      };
      requestAnimationFrame(animateMatrix);
    }
  }

  /* ==================== Honest Data-Driven Charts (History & Report Detail) ==================== */
  function drawHistoryChart() {
    const canvas = $("history-chart");
    const avgEl = $("history-avg-label");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(320, rect.width || 680);
    const h = 150;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const isLight = document.documentElement.getAttribute("data-theme") === "light";
    ctx.clearRect(0, 0, w, h);

    const buckets = [
      { label: "0.00–0.15 LOWER", count: 0, color: isLight ? "#0f766e" : "#00f5a0" },
      { label: "0.16–0.49 BORDERLINE", count: 0, color: isLight ? "#026dcc" : "#00f0ff" },
      { label: "0.50–0.84 MODERATE", count: 0, color: isLight ? "#b45309" : "#ffb703" },
      { label: "0.85–1.00 HIGHER", count: 0, color: isLight ? "#be185d" : "#ff2a9d" },
    ];
    let sum = 0;
    state.reports.forEach((r) => {
      const s = Number(r.score ?? 0);
      sum += s;
      if (s <= 0.15) buckets[0].count += 1;
      else if (s < 0.5) buckets[1].count += 1;
      else if (s < 0.85) buckets[2].count += 1;
      else buckets[3].count += 1;
    });

    if (avgEl) {
      avgEl.textContent = state.reports.length
        ? `AVG: ${(sum / state.reports.length).toFixed(3)} · N=${state.reports.length}`
        : "AVG: — · N=0";
    }

    const maxCount = Math.max(1, ...buckets.map((b) => b.count));
    const padX = 28;
    const padBottom = 34;
    const chartH = h - padBottom - 24;
    const slotW = (w - padX * 2) / buckets.length;

    // Horizontal reference guide lines
    ctx.strokeStyle = isLight ? "rgba(20,22,24,0.1)" : "rgba(255,255,255,0.08)";
    ctx.lineWidth = 1;
    for (let g = 0; g <= 2; g++) {
      const gy = 20 + (chartH * g) / 2;
      ctx.beginPath();
      ctx.moveTo(padX, gy);
      ctx.lineTo(w - padX, gy);
      ctx.stroke();
    }

    ctx.font = "700 10px 'JetBrains Mono', ui-monospace, monospace";
    buckets.forEach((b, i) => {
      const bx = padX + i * slotW + slotW * 0.18;
      const bw = slotW * 0.64;
      const bh = state.reports.length ? (b.count / maxCount) * chartH : 4;
      const by = 20 + chartH - bh;

      ctx.fillStyle = b.color;
      ctx.globalAlpha = state.reports.length ? 0.86 : 0.22;
      ctx.fillRect(bx, by, bw, bh);
      ctx.globalAlpha = 1;

      ctx.fillStyle = isLight ? "#141618" : "#f8f9fa";
      ctx.textAlign = "center";
      ctx.fillText(String(b.count), bx + bw / 2, by - 6);

      ctx.fillStyle = isLight ? "#4b5259" : "#94a3b8";
      ctx.font = "600 9px 'JetBrains Mono', ui-monospace, monospace";
      ctx.fillText(b.label, bx + bw / 2, h - 12);
      ctx.font = "700 10px 'JetBrains Mono', ui-monospace, monospace";
    });
    ctx.textAlign = "left";
  }

  function drawReportBandGraph(score, threshold) {
    const canvas = $("res-band-graph");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(300, rect.width || 560);
    const h = 145;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const isLight = document.documentElement.getAttribute("data-theme") === "light";
    ctx.clearRect(0, 0, w, h);

    const padX = 24;
    const barY = 56;
    const barH = 28;
    const barW = w - padX * 2;

    const zones = [
      { from: 0, to: 0.15, color: isLight ? "rgba(15,118,110,0.28)" : "rgba(0,245,160,0.28)", name: "LOWER" },
      { from: 0.15, to: 0.5, color: isLight ? "rgba(2,109,204,0.22)" : "rgba(0,240,255,0.22)", name: "BORDERLINE" },
      { from: 0.5, to: 0.85, color: isLight ? "rgba(180,83,9,0.25)" : "rgba(255,183,3,0.24)", name: "MODERATE" },
      { from: 0.85, to: 1.0, color: isLight ? "rgba(190,24,93,0.28)" : "rgba(255,42,157,0.3)", name: "HIGHER" },
    ];

    ctx.font = "700 9px 'JetBrains Mono', ui-monospace, monospace";
    zones.forEach((z) => {
      const zx = padX + z.from * barW;
      const zw = (z.to - z.from) * barW;
      ctx.fillStyle = z.color;
      ctx.fillRect(zx, barY, zw, barH);
      ctx.strokeStyle = isLight ? "rgba(20,22,24,0.18)" : "rgba(255,255,255,0.16)";
      ctx.strokeRect(zx, barY, zw, barH);
      ctx.fillStyle = isLight ? "#4b5259" : "#a8b7cc";
      ctx.textAlign = "center";
      ctx.fillText(z.name, zx + zw / 2, barY + barH + 16);
    });

    // Threshold vertical marker
    const tx = padX + threshold * barW;
    ctx.strokeStyle = isLight ? "#141618" : "#ffffff";
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(tx, barY - 12);
    ctx.lineTo(tx, barY + barH + 4);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = isLight ? "#141618" : "#ffffff";
    ctx.textAlign = "center";
    ctx.fillText(`THRESH ${threshold.toFixed(2)}`, tx, barY - 18);

    // Exact score needle & margin line
    const sx = padX + Math.max(0, Math.min(1, score)) * barW;
    ctx.strokeStyle = isLight ? "#be185d" : "#ff2a9d";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(sx, barY - 6);
    ctx.lineTo(sx, barY + barH + 6);
    ctx.stroke();
    ctx.fillStyle = isLight ? "#be185d" : "#00f0ff";
    ctx.beginPath();
    ctx.arc(sx, barY + barH / 2, 6, 0, Math.PI * 2);
    ctx.fill();

    // Margin delta readout at bottom
    const delta = score - threshold;
    ctx.textAlign = "left";
    ctx.font = "700 10px 'JetBrains Mono', ui-monospace, monospace";
    ctx.fillStyle = isLight ? "#026dcc" : "#00f0ff";
    ctx.fillText(
      `SCORE: ${score.toFixed(3)}   |   DELTA VS THRESHOLD: ${delta >= 0 ? "+" : ""}${delta.toFixed(3)}`,
      padX,
      h - 14
    );
  }

  /* ==================== History Module ==================== */
  function renderHistory() {
    drawHistoryChart();
    const list = $("history-list");
    const empty = $("history-empty");
    const query = ($("history-search").value || "").trim().toLowerCase();
    const filter = $("history-filter").value || "all";

    const filtered = state.reports.filter((r) => {
      if (filter === "simulated" && !r.is_simulated) return false;
      if (filter === "ai_generated_estimate" && (r.prediction !== "ai_generated_estimate" || r.is_simulated)) return false;
      if (filter === "no_strong_ai_signal" && (r.prediction !== "no_strong_ai_signal" || r.is_simulated)) return false;
      if (query) {
        const hay = `${r.report_id} ${r.image_info?.filename || ""} ${r.model?.name || ""}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });

    list.innerHTML = "";
    empty.hidden = filtered.length > 0;

    filtered.forEach((report) => {
      const card = document.createElement("article");
      card.className = "card glass-card record-card spotlight";

      const main = document.createElement("div");
      main.className = "record-main";

      const titleRow = document.createElement("div");
      titleRow.className = "record-title-row";

      const title = document.createElement("span");
      title.className = "record-title";
      title.textContent = report.image_info?.filename || report.report_id;

      const badge = document.createElement("span");
      const kind = report.is_simulated ? "sim" : (report.prediction === "ai_generated_estimate" ? "ai" : "real");
      badge.className = `prediction-badge badge-${kind}`;
      badge.textContent = report.is_simulated
        ? `SIMULATED · ${Number(report.score).toFixed(3)}`
        : `${Number(report.score).toFixed(3)} · ${report.prediction === "ai_generated_estimate" ? "AI signal" : "Lower signal"}`;

      titleRow.append(title, badge);

      const sub = document.createElement("p");
      sub.className = "record-sub";
      const when = report.timestamp ? new Date(report.timestamp).toLocaleString() : "—";
      sub.textContent = `${report.report_id} · ${report.image_info?.format || "IMAGE"} · ${when}`;

      main.append(titleRow, sub);

      const actions = document.createElement("div");
      actions.className = "record-actions";

      const btnOpen = document.createElement("button");
      btnOpen.type = "button";
      btnOpen.className = "btn btn-secondary";
      btnOpen.textContent = "Open Report";
      btnOpen.addEventListener("click", () => renderReport(report, false));

      const btnDel = document.createElement("button");
      btnDel.type = "button";
      btnDel.className = "btn btn-danger";
      btnDel.textContent = "Delete";
      btnDel.addEventListener("click", () => {
        state.reports = state.reports.filter((item) => item.report_id !== report.report_id);
        saveJsonStorage(STORAGE_REPORTS, state.reports);
        updateCounters();
        renderHistory();
        showToast(`Deleted ${report.report_id}`);
      });

      actions.append(btnOpen, btnDel);
      card.append(main, actions);
      list.appendChild(card);
    });
  }

  /* ==================== Identity Vault Module ==================== */
  function openIncidentForm(prefill = null) {
    const form = $("incident-form");
    form.hidden = false;
    $("inc-title").value = prefill?.title || "";
    $("inc-category").value = prefill?.category || "Impersonation";
    $("inc-status").value = prefill?.status || "Open";
    $("inc-url").value = prefill?.url || "";
    $("inc-notes").value = prefill?.notes || "";
    $("inc-title").focus();
  }

  function renderReadiness() {
    const grid = $("readiness-grid");
    const pctEl = $("readiness-pct");
    if (!grid) return;
    let checkedIds = [];
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_READINESS) || "[]");
      if (Array.isArray(raw)) checkedIds = raw;
    } catch {}
    const checkedSet = new Set(checkedIds);
    grid.innerHTML = "";
    READINESS_ITEMS.forEach((item) => {
      const isChecked = checkedSet.has(item.id);
      const label = document.createElement("label");
      label.className = "ready-tile" + (isChecked ? " checked" : "");
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = isChecked;
      cb.addEventListener("change", () => {
        if (cb.checked) checkedSet.add(item.id);
        else checkedSet.delete(item.id);
        try { localStorage.setItem(STORAGE_READINESS, JSON.stringify([...checkedSet])); } catch {}
        updateCounters();
        renderReadiness();
      });
      const textWrap = document.createElement("div");
      const strong = document.createElement("strong");
      strong.textContent = item.title;
      const span = document.createElement("span");
      span.textContent = item.desc;
      textWrap.append(strong, span);
      label.append(cb, textWrap);
      grid.appendChild(label);
    });
    if (pctEl) pctEl.textContent = `${checkedSet.size}/${READINESS_ITEMS.length}`;
  }

  function renderIncidents() {
    renderReadiness();
    const list = $("incident-list");
    const empty = $("incident-empty");
    list.innerHTML = "";
    empty.hidden = state.incidents.length > 0;

    state.incidents.forEach((inc) => {
      const card = document.createElement("article");
      card.className = "card glass-card record-card spotlight";

      const main = document.createElement("div");
      main.className = "record-main";

      const titleRow = document.createElement("div");
      titleRow.className = "record-title-row";

      const title = document.createElement("span");
      title.className = "record-title";
      title.textContent = inc.title;

      const statusPill = document.createElement("span");
      statusPill.className = "status-pill-inline" + (
        inc.status === "Resolved" ? " st-resolved" : (inc.status === "Reported" ? " st-reported" : "")
      );
      statusPill.textContent = inc.status;

      const catChip = document.createElement("code");
      catChip.textContent = inc.category;

      titleRow.append(title, statusPill, catChip);

      const sub = document.createElement("p");
      sub.className = "record-sub";
      const created = inc.created_at ? new Date(inc.created_at).toLocaleString() : "";
      sub.textContent = `${inc.id} · ${created}` + (inc.url ? ` · ${inc.url}` : "");

      main.append(titleRow, sub);

      if (inc.notes) {
        const notes = document.createElement("p");
        notes.className = "record-sub";
        notes.textContent = inc.notes;
        main.appendChild(notes);
      }

      const actions = document.createElement("div");
      actions.className = "record-actions";

      const statusSelect = document.createElement("select");
      statusSelect.className = "field-select";
      statusSelect.style.width = "auto";
      ["Open", "Reported", "Monitoring", "Resolved"].forEach((st) => {
        const opt = document.createElement("option");
        opt.value = st;
        opt.textContent = st;
        if (inc.status === st) opt.selected = true;
        statusSelect.appendChild(opt);
      });
      statusSelect.addEventListener("change", () => {
        inc.status = statusSelect.value;
        saveJsonStorage(STORAGE_INCIDENTS, state.incidents);
        renderIncidents();
        showToast(`Status updated to ${inc.status}`);
      });

      const btnPdf = document.createElement("button");
      btnPdf.type = "button";
      btnPdf.className = "btn btn-secondary";
      btnPdf.textContent = "Export PDF";
      btnPdf.addEventListener("click", async () => {
        btnPdf.disabled = true;
        btnPdf.textContent = "PDF…";
        try {
          const res = await fetch("/api/v1/evidence/export-pdf", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              id: inc.id || "N/A",
              title: inc.title || "Untitled Incident",
              category: inc.category || "General",
              status: inc.status || "Open",
              created_at: inc.created_at || "",
              url: inc.url || "",
              notes: inc.notes || "",
            }),
          });
          if (!res.ok) throw new Error("PDF export failed");
          const blob = await res.blob();
          const dlUrl = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = dlUrl;
          a.download = `minervaai-evidence-${inc.id || "bundle"}.pdf`;
          document.body.appendChild(a);
          a.click();
          a.remove();
          URL.revokeObjectURL(dlUrl);
          showToast(`Exported PDF bundle for ${inc.id}`);
        } catch {
          showToast("Could not export PDF bundle.");
        } finally {
          btnPdf.disabled = false;
          btnPdf.textContent = "Export PDF";
        }
      });

      const btnDel = document.createElement("button");
      btnDel.type = "button";
      btnDel.className = "btn btn-danger";
      btnDel.textContent = "Delete";
      btnDel.addEventListener("click", () => {
        state.incidents = state.incidents.filter((item) => item.id !== inc.id);
        saveJsonStorage(STORAGE_INCIDENTS, state.incidents);
        updateCounters();
        renderIncidents();
        showToast(`Removed ${inc.id}`);
      });

      actions.append(statusSelect, btnPdf, btnDel);
      card.append(main, actions);
      list.appendChild(card);
    });
  }

  /* ==================== Command Palette & Diagnostics ==================== */
  function openPalette(open) {
    $("palette-backdrop").hidden = !open;
  }

  function openDiagnostics(open) {
    $("diag-backdrop").hidden = !open;
    if (open) {
      $("diag-json").textContent = state.health
        ? JSON.stringify(state.health, null, 2)
        : "Health telemetry unavailable.";
    }
  }

  /* ==================== Upload & Validation ==================== */
  function setError(title, message) {
    const box = $("upload-error");
    if (!message) {
      box.hidden = true;
      return;
    }
    $("upload-error-title").textContent = title || "Unable to analyze image";
    $("upload-error-text").textContent = message;
    box.hidden = false;
  }

  function setProgress(visible, label = "Validating image…", pct = 0) {
    const panel = $("progress-panel");
    panel.hidden = !visible;
    $("scanner-frame").classList.toggle("scanning", visible);
    if (visible) {
      $("progress-label").textContent = label;
      $("progress-pct").textContent = `${pct}%`;
      $("progress-bar").style.width = `${pct}%`;
    }
  }

  function clearSelectedFile() {
    state.selectedFile = null;
    if (state.previewObjectUrl) {
      URL.revokeObjectURL(state.previewObjectUrl);
      state.previewObjectUrl = null;
    }
    $("file-input").value = "";
    $("dropzone-empty").hidden = false;
    $("dropzone-preview").hidden = true;
    $("scanner-frame").classList.remove("scanning");
    $("btn-analyze").disabled = true;
    setError(null, null);
  }

  async function validateFileClientSide(file) {
    if (!file) return { ok: false, message: "Please select an image file." };
    const typeOk = ALLOWED_TYPES.has(file.type) || ALLOWED_EXT.test(file.name);
    if (!typeOk) {
      return {
        ok: false,
        title: "Unsupported file format",
        message: "Please choose a JPEG, PNG, or WEBP image. The server will also verify actual file contents.",
      };
    }
    if (file.size === 0) {
      return { ok: false, title: "Empty file", message: "The selected file is empty." };
    }
    if (file.size > state.limits.maxFileSizeBytes) {
      return {
        ok: false,
        title: "File exceeds size limit",
        message: `This file is ${formatBytes(file.size)}, which exceeds the ${state.limits.maxFileSizeMb} MB limit.`,
      };
    }

    const url = URL.createObjectURL(file);
    try {
      const dims = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
        img.onerror = () => reject(new Error("Could not decode image preview."));
        img.src = url;
      });
      const pixels = dims.width * dims.height;
      if (pixels > state.limits.maxImagePixels) {
        URL.revokeObjectURL(url);
        return {
          ok: false,
          title: "Image dimensions too large",
          message: `This image is ${dims.width}×${dims.height} (${(pixels / 1_000_000).toFixed(1)} MP), exceeding the ${state.limits.maxMegapixels} MP limit.`,
        };
      }
      return { ok: true, dims, url };
    } catch {
      URL.revokeObjectURL(url);
      return {
        ok: false,
        title: "Unreadable image",
        message: "The browser could not decode this file as a valid JPEG, PNG, or WEBP image.",
      };
    }
  }

  async function handleFileSelection(file) {
    setError(null, null);
    const check = await validateFileClientSide(file);
    if (!check.ok) {
      clearSelectedFile();
      setError(check.title, check.message);
      return;
    }
    if (state.previewObjectUrl) {
      URL.revokeObjectURL(state.previewObjectUrl);
    }
    state.selectedFile = file;
    state.previewObjectUrl = check.url;

    $("preview-image").src = check.url;
    $("preview-filename").textContent = file.name;
    $("preview-details").textContent =
      `${formatBytes(file.size)} · ${check.dims.width} × ${check.dims.height} px · ` +
      `${((check.dims.width * check.dims.height) / 1_000_000).toFixed(2)} MP`;

    $("dropzone-empty").hidden = true;
    $("dropzone-preview").hidden = false;
    $("btn-analyze").disabled = false;
  }

  async function loadHealth() {
    const dot = $("health-dot");
    const text = $("health-text");
    const banner = $("model-status-banner");
    const optinRow = $("sim-optin-row");

    try {
      const res = await fetch("/api/health", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      state.health = data;

      if (data.limits) {
        state.limits = {
          maxFileSizeBytes: data.limits.max_file_size_bytes,
          maxFileSizeMb: data.limits.max_file_size_mb,
          maxImagePixels: data.limits.max_image_pixels,
          maxMegapixels: data.limits.max_megapixels,
        };
        $("limit-mb").textContent = data.limits.max_file_size_mb;
        $("limit-mp").textContent = data.limits.max_megapixels;
        if ($("card-detect-limits")) {
          $("card-detect-limits").textContent = `${data.limits.max_file_size_mb} MB · ${data.limits.max_megapixels} MP`;
        }
      }

      const det = data.detector || {};
      if (det.model_name) $("spec-model-name").textContent = det.model_name;

      if (det.state === "loaded" || det.state === "ready_to_load" || det.state === "cloud_gpu_ready") {
        dot.className = "status-dot dot-ok";
        text.textContent = det.state === "cloud_gpu_ready"
          ? "Cloud ML ready"
          : (det.state === "loaded" ? "Model ready" : "API ready");
        if ($("card-detect-status")) {
          $("card-detect-status").textContent = det.state === "cloud_gpu_ready"
            ? "CLOUD ML ONLINE"
            : (det.state === "loaded" ? "MODEL ONLINE" : "API ONLINE");
        }
        banner.hidden = true;
      } else if (det.state === "simulated") {
        dot.className = "status-dot dot-warn";
        text.textContent = "Preview mode";
        if ($("card-detect-status")) $("card-detect-status").textContent = "PREVIEW MODE";
        banner.hidden = false;
        $("model-banner-title").textContent = "Development Simulated Preview Mode Active";
        $("model-banner-text").textContent = det.message;
        optinRow.hidden = true;
      } else {
        dot.className = "status-dot dot-warn";
        text.textContent = "API ready · no ML model";
        if ($("card-detect-status")) $("card-detect-status").textContent = "API READY";
        banner.hidden = false;
        $("model-banner-title").textContent = "Live ML detector is not installed on this machine yet";
        $("model-banner-text").textContent = det.message || "Install backend/requirements-ml.txt to enable abacusai/Smaug-AI-Image-Detector.";
        optinRow.hidden = !data.allow_simulated_preview;
      }
    } catch {
      dot.className = "status-dot dot-err";
      text.textContent = "API unreachable";
      if ($("card-detect-status")) $("card-detect-status").textContent = "OFFLINE";
      banner.hidden = false;
      $("model-banner-title").textContent = "Backend API is not responding";
      $("model-banner-text").textContent = "Make sure the FastAPI server is running and reload this page.";
      optinRow.hidden = true;
    }
  }

  function appendMetaItem(dl, label, value) {
    const wrap = document.createElement("div");
    const dt = document.createElement("dt");
    const dd = document.createElement("dd");
    dt.textContent = label;
    dd.textContent = value;
    wrap.append(dt, dd);
    dl.appendChild(wrap);
  }

  function fillList(ul, items) {
    ul.innerHTML = "";
    (items || []).forEach((item) => {
      const li = document.createElement("li");
      li.textContent = item;
      ul.appendChild(li);
    });
  }

  function animateNumber(el, target, duration = 650) {
    const start = performance.now();
    function tick(now) {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      el.textContent = (target * eased).toFixed(3);
      if (t < 1) requestAnimationFrame(tick);
      else el.textContent = target.toFixed(3);
    }
    requestAnimationFrame(tick);
  }

  function renderReport(report, withLivePreview = true) {
    state.lastReport = report;
    $("nav-result").hidden = false;

    $("res-report-id").textContent = report.report_id;
    $("res-status").textContent = report.status;
    $("res-headline").textContent = report.headline;
    $("res-simulated-banner").hidden = !report.is_simulated;

    const imgEl = $("res-image");
    const noPrev = $("res-no-preview");
    if (withLivePreview && state.previewObjectUrl) {
      imgEl.src = state.previewObjectUrl;
      imgEl.hidden = false;
      noPrev.hidden = true;
    } else {
      imgEl.removeAttribute("src");
      imgEl.hidden = true;
      noPrev.hidden = false;
    }

    const badge = $("res-badge");
    badge.textContent = report.prediction_label;
    const isAi = report.prediction === "ai_generated_estimate";
    const styleKind = report.is_simulated ? "sim" : (isAi ? "ai" : "real");
    badge.className = `prediction-badge badge-${styleKind}`;

    const scoreNum = Math.max(0, Math.min(1, Number(report.score ?? 0)));
    const thresholdNum = Math.max(0, Math.min(1, Number(report.threshold ?? 0.5)));
    $("res-score-label").textContent = report.is_simulated ? "SIMULATED" : "SCORE";
    animateNumber($("res-score-value"), scoreNum);
    $("res-threshold").textContent = thresholdNum.toFixed(2);
    $("res-score-semantics").textContent = report.score_semantics || "";

    const arc = $("res-gauge-arc");
    arc.className = `gauge-arc arc-${styleKind}`;
    arc.style.strokeDashoffset = String(GAUGE_CIRCUMFERENCE);
    requestAnimationFrame(() => {
      arc.style.strokeDashoffset = String(GAUGE_CIRCUMFERENCE * (1 - scoreNum));
    });

    const fill = $("res-meter-fill");
    fill.style.width = `${scoreNum * 100}%`;
    fill.className = `meter-fill fill-${styleKind}`;
    $("res-meter-threshold").style.left = `${thresholdNum * 100}%`;
    $("res-meter-aria").setAttribute("aria-label", `Score ${scoreNum.toFixed(3)} out of 1.00 with threshold ${thresholdNum.toFixed(2)}`);

    $("res-explanation").textContent = report.explanation;
    fillList($("res-limitations"), report.limitations);
    fillList($("res-next-steps"), report.next_steps);
    if ($("pipe-model-tag")) {
      $("pipe-model-tag").textContent = report.is_simulated ? "SIMULATOR" : "SMAUG MODEL";
    }
    requestAnimationFrame(() => drawReportBandGraph(scoreNum, thresholdNum));

    const imgMeta = $("res-image-meta");
    imgMeta.innerHTML = "";
    const info = report.image_info || {};
    appendMetaItem(imgMeta, "Filename", info.filename || "—");
    appendMetaItem(imgMeta, "Format", info.format || "—");
    appendMetaItem(imgMeta, "Dimensions", info.width && info.height ? `${info.width} × ${info.height} px (${info.megapixels} MP)` : "—");
    appendMetaItem(imgMeta, "Size", info.size_bytes != null ? formatBytes(info.size_bytes) : "—");
    appendMetaItem(imgMeta, "Server retention", info.retained_on_server ? "Retained" : "Not retained (discarded)");

    const modelMeta = $("res-model-meta");
    modelMeta.innerHTML = "";
    const model = report.model || {};
    appendMetaItem(modelMeta, "Model name", model.name || "—");
    appendMetaItem(modelMeta, "Version / config", model.version || "—");
    appendMetaItem(modelMeta, "Device", model.device || "—");
    appendMetaItem(modelMeta, "Inference latency", model.inference_ms != null ? `${model.inference_ms} ms` : "—");
    appendMetaItem(modelMeta, "Analyzed at (UTC)", report.timestamp ? new Date(report.timestamp).toLocaleString() : "—");
    appendMetaItem(modelMeta, "Output note", model.raw_output_note || "—");

    showView("result");
  }

  async function runAnalysis() {
    if (!state.selectedFile || state.isAnalyzing) return;
    state.isAnalyzing = true;
    setError(null, null);
    $("btn-analyze").disabled = true;
    $("btn-clear-file").disabled = true;

    const useSim = $("sim-optin-checkbox").checked;
    const url = useSim
      ? "/api/v1/detect/image?preview_simulated=true"
      : "/api/v1/detect/image";

    setProgress(true, "Verifying magic bytes & dimensions…", 28);

    const formData = new FormData();
    formData.append("file", state.selectedFile);

    try {
      const progressTimer = setTimeout(() => {
        if (state.isAnalyzing) {
          setProgress(true, useSim ? "Generating simulated preview report…" : "Running AI-image detector…", 72);
        }
      }, 300);

      const response = await fetch(url, { method: "POST", body: formData });
      clearTimeout(progressTimer);

      const payload = await response.json().catch(() => ({}));

      if (!response.ok) {
        const err = payload.error || {};
        let title = "Analysis could not be completed";
        if (err.code === "MODEL_UNAVAILABLE") title = "Live model not yet installed";
        else if (err.code === "FILE_TOO_LARGE") title = "File exceeds size limit";
        else if (err.code === "UNSUPPORTED_FORMAT") title = "Unsupported image format";
        else if (err.code === "RATE_LIMITED") title = "Too many requests";
        else if (err.code === "SERVER_BUSY") title = "Scanner busy";

        setError(title, err.message || `Request failed with HTTP ${response.status}.`);
        setProgress(false);

        if (err.code === "MODEL_UNAVAILABLE" && err.can_use_simulated_preview) {
          $("model-status-banner").hidden = false;
          $("sim-optin-row").hidden = false;
          $("sim-optin-checkbox").focus();
        }
        return;
      }

      saveReportToHistory(payload);
      setProgress(true, "Report sealed & saved locally", 100);
      setTimeout(() => {
        setProgress(false);
        renderReport(payload, true);
        showToast(`Report ${payload.report_id} saved to History`);
      }, 220);
    } catch {
      setProgress(false);
      setError("Network error", "Could not reach the MinervaAI backend. Check that the local server is running.");
    } finally {
      state.isAnalyzing = false;
      $("btn-analyze").disabled = !state.selectedFile;
      $("btn-clear-file").disabled = false;
    }
  }

  // Event wiring
  $("nav-brand").addEventListener("click", () => showView("landing"));
  $("nav-brand").addEventListener("dblclick", () => openDiagnostics(true));
  document.querySelectorAll(".nav-link").forEach((btn) => {
    btn.addEventListener("click", () => showView(btn.dataset.view));
  });
  document.querySelectorAll(".clickable-card").forEach((card) => {
    card.addEventListener("click", () => showView(card.dataset.goto));
  });

  $("cta-start-detect").addEventListener("click", () => showView("detect"));
  $("cta-open-vault").addEventListener("click", () => showView("protect"));
  $("btn-history-new").addEventListener("click", () => showView("detect"));
  $("btn-empty-scan").addEventListener("click", () => showView("detect"));
  $("btn-export-history").addEventListener("click", () => {
    downloadJson("minervaai-history.json", state.reports);
    showToast("Exported report history");
  });
  $("history-search").addEventListener("input", renderHistory);
  $("history-filter").addEventListener("change", renderHistory);

  // Identity Vault events
  $("btn-new-incident").addEventListener("click", () => openIncidentForm());
  $("btn-cancel-incident").addEventListener("click", () => { $("incident-form").hidden = true; });
  $("incident-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const title = $("inc-title").value.trim();
    if (!title) return;
    const inc = {
      id: `INC-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
      title,
      category: $("inc-category").value,
      status: $("inc-status").value,
      url: $("inc-url").value.trim(),
      notes: $("inc-notes").value.trim(),
      created_at: new Date().toISOString(),
    };
    state.incidents.unshift(inc);
    saveJsonStorage(STORAGE_INCIDENTS, state.incidents);
    $("incident-form").hidden = true;
    updateCounters();
    renderIncidents();
    showToast(`Saved ${inc.id} to Identity Vault`);
  });

  // Settings events
  $("btn-theme").addEventListener("click", toggleTheme);
  $("btn-settings-theme").addEventListener("click", toggleTheme);
  $("btn-export-all").addEventListener("click", () => {
    downloadJson("minervaai-local-export.json", {
      exported_at: new Date().toISOString(),
      reports: state.reports,
      incidents: state.incidents,
    });
    showToast("Exported all local data");
  });
  $("btn-wipe-data").addEventListener("click", () => {
    if (!confirm("Delete all locally saved report history and Identity Vault records on this device?")) return;
    state.reports = [];
    state.incidents = [];
    state.lastReport = null;
    saveJsonStorage(STORAGE_REPORTS, []);
    saveJsonStorage(STORAGE_INCIDENTS, []);
    $("nav-result").hidden = true;
    updateCounters();
    showToast("All local data deleted");
  });

  // Modals & shortcuts
  $("btn-palette").addEventListener("click", () => openPalette(true));
  $("palette-close").addEventListener("click", () => openPalette(false));
  $("palette-backdrop").addEventListener("click", (e) => {
    if (e.target === $("palette-backdrop")) openPalette(false);
  });
  $("health-pill").addEventListener("click", () => openDiagnostics(true));
  $("diag-close").addEventListener("click", () => openDiagnostics(false));
  $("diag-backdrop").addEventListener("click", (e) => {
    if (e.target === $("diag-backdrop")) openDiagnostics(false);
  });

  document.querySelectorAll(".palette-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      openPalette(false);
      const a = btn.dataset.action;
      if (a === "goto-landing") showView("landing");
      else if (a === "goto-detect") showView("detect");
      else if (a === "goto-forensics") showView("forensics");
      else if (a === "goto-academy") showView("academy");
      else if (a === "goto-financial") showView("financial");
      else if (a === "goto-legal") showView("legal");
      else if (a === "goto-history") showView("history");
      else if (a === "goto-protect") showView("protect");
      else if (a === "goto-settings") showView("settings");
      else if (a === "toggle-theme") toggleTheme();
      else if (a === "open-diag") openDiagnostics(true);
    });
  });

  window.addEventListener("keydown", (e) => {
    const tag = (e.target?.tagName || "").toLowerCase();
    const typing = tag === "input" || tag === "textarea" || tag === "select";

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      openPalette($("palette-backdrop").hidden);
    } else if (e.key === "Escape") {
      openPalette(false);
      openDiagnostics(false);
    } else if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === "m") toggleTheme();
      else if (k === "1") showView("landing");
      else if (k === "2") showView("detect");
      else if (k === "3") showView("history");
      else if (k === "4") showView("protect");
      else if (k === "5") showView("settings");
      else if (k === "6") showView("forensics");
      else if (k === "7") showView("academy");
      else if (k === "8") showView("legal");
      else if (k === "9") showView("financial");
    }
  });

  // Report actions
  $("btn-copy-id").addEventListener("click", async () => {
    const id = $("res-report-id").textContent;
    if (!id || id === "—") return;
    try { await navigator.clipboard.writeText(id); showToast(`Copied ${id}`); }
    catch { showToast(id); }
  });
  $("btn-download-json").addEventListener("click", () => {
    if (state.lastReport) {
      downloadJson(`${state.lastReport.report_id || "minervaai-report"}.json`, state.lastReport);
      showToast("JSON report downloaded");
    }
  });
  $("btn-log-from-report").addEventListener("click", () => {
    const r = state.lastReport;
    showView("protect");
    openIncidentForm({
      title: r ? `Review: ${r.image_info?.filename || r.report_id}` : "",
      category: "Suspected AI Image",
      status: "Open",
      notes: r ? `Linked Report ID: ${r.report_id} | Score: ${Number(r.score).toFixed(3)} (${r.is_simulated ? "Simulated" : "Model"})` : "",
    });
  });
  $("btn-analyze-another").addEventListener("click", () => {
    clearSelectedFile();
    showView("detect");
  });

  // Dropzone events
  const dropzone = $("dropzone");
  const fileInput = $("file-input");

  dropzone.addEventListener("click", (e) => {
    if (e.target.closest("#btn-clear-file")) return;
    fileInput.click();
  });
  dropzone.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      fileInput.click();
    }
  });
  ["dragenter", "dragover"].forEach((evt) => {
    dropzone.addEventListener(evt, (e) => {
      e.preventDefault();
      dropzone.classList.add("dragover");
    });
  });
  ["dragleave", "drop"].forEach((evt) => {
    dropzone.addEventListener(evt, (e) => {
      e.preventDefault();
      dropzone.classList.remove("dragover");
    });
  });
  dropzone.addEventListener("drop", (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (file) handleFileSelection(file);
  });
  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    if (file) handleFileSelection(file);
  });

  $("btn-clear-file").addEventListener("click", (e) => {
    e.stopPropagation();
    clearSelectedFile();
  });
  $("btn-analyze").addEventListener("click", runAnalysis);

  /* ==================== Fluid Cursor Aura, Scroll Rail, Clock & 3D Tilt ==================== */
  function initCursorAura() {
    const aura = $("cursor-aura");
    if (!aura || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let tx = -400, ty = -400, cx = -400, cy = -400;
    window.addEventListener("pointermove", (e) => {
      tx = e.clientX;
      ty = e.clientY;
    }, { passive: true });
    function loop() {
      cx += (tx - cx) * 0.1;
      cy += (ty - cy) * 0.1;
      aura.style.transform = `translate3d(${cx.toFixed(1)}px, ${cy.toFixed(1)}px, 0)`;
      requestAnimationFrame(loop);
    }
    requestAnimationFrame(loop);
  }

  function initScrollProgress() {
    const bar = $("scroll-progress");
    if (!bar) return;
    const onScroll = () => {
      const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      const pct = Math.min(100, (window.scrollY / max) * 100);
      bar.style.width = `${pct.toFixed(2)}%`;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
  }

  function initHudClock() {
    const el = $("hud-clock");
    if (!el) return;
    const tick = () => {
      const now = new Date();
      el.textContent = now.toISOString().slice(11, 19) + " UTC";
    };
    tick();
    setInterval(tick, 1000);
  }

  function initCardTilt() {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    document.querySelectorAll(".pillar-card").forEach((card) => {
      card.classList.add("tilt-card");
      card.addEventListener("pointermove", (e) => {
        const r = card.getBoundingClientRect();
        const px = (e.clientX - r.left) / r.width - 0.5;
        const py = (e.clientY - r.top) / r.height - 0.5;
        card.style.transform = `perspective(900px) rotateY(${(px * 9).toFixed(2)}deg) rotateX(${(-py * 8).toFixed(2)}deg) translateY(-4px)`;
      });
      card.addEventListener("pointerleave", () => {
        card.style.transform = "";
      });
    });
  }

  /* ==================== Interactive 3D Artifact Mini-Viewports ==================== */
  function setupMiniCanvas(id) {
    const canvas = $(id);
    if (!canvas) return null;
    const ctx = canvas.getContext("2d");
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let w = 320, h = 170;
    const resize = () => {
      const r = canvas.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) { w = r.width; h = r.height; }
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener("resize", resize);
    const stateObj = { canvas, ctx, w: () => w, h: () => h, speedMult: 1 };
    canvas.parentElement?.addEventListener("pointerenter", () => { stateObj.speedMult = 2.6; });
    canvas.parentElement?.addEventListener("pointerleave", () => { stateObj.speedMult = 1; });
    return stateObj;
  }

  function init3DArtifacts() {
    const torusC = setupMiniCanvas("canvas-3d-torus");
    const helixC = setupMiniCanvas("canvas-3d-helix");
    const octaC = setupMiniCanvas("canvas-3d-octa");
    if (!torusC && !helixC && !octaC) return;

    const rotAndProj = (x, y, z, rx, ry, s, cx, cy) => {
      const cyr = Math.cos(ry), syr = Math.sin(ry);
      const cxr = Math.cos(rx), sxr = Math.sin(rx);
      const x1 = x * cyr - z * syr;
      const z1 = x * syr + z * cyr;
      const y2 = y * cxr - z1 * sxr;
      const z2 = y * sxr + z1 * cxr;
      const p = 4.2 / (4.2 - z2);
      return { x: x1, y: y2, z: z2, sx: cx + x1 * s * p, sy: cy + y2 * s * p, p };
    };

    const drawSubtleFloor = (ctx, cx, cy, w, h, color) => {
      const g = ctx.createRadialGradient(cx, cy + h * 0.34, 4, cx, cy + h * 0.34, w * 0.36);
      g.addColorStop(0, color);
      g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.ellipse(cx, cy + h * 0.34, w * 0.36, h * 0.14, 0, 0, Math.PI * 2);
      ctx.fill();
    };

    let tT = 0, tH = 0, tO = 0;

    function loop() {
      const isLight = document.documentElement.getAttribute("data-theme") === "light";

      // 01 // Studio-Shaded Volumetric Torus
      if (torusC) {
        tT += 0.011 * torusC.speedMult;
        const { ctx } = torusC;
        const w = torusC.w(), h = torusC.h();
        ctx.clearRect(0, 0, w, h);
        const cx = w / 2, cy = h / 2 - 2, s = Math.min(w, h) * 0.36;
        drawSubtleFloor(ctx, cx, cy, w, h, isLight ? "rgba(2,109,204,0.14)" : "rgba(0,240,255,0.18)");

        const U = 30, V = 16;
        const R = 1.0, r = 0.38;
        const rx = 0.58 + Math.sin(tT * 0.5) * 0.12;
        const ry = tT * 0.85;
        const lx = -0.42, ly = -0.62, lz = 0.66;

        const quads = [];
        for (let i = 0; i < U; i++) {
          const u0 = (i / U) * Math.PI * 2;
          const u1 = ((i + 1) / U) * Math.PI * 2;
          const um = (u0 + u1) * 0.5;
          for (let j = 0; j < V; j++) {
            const v0 = (j / V) * Math.PI * 2;
            const v1 = ((j + 1) / V) * Math.PI * 2;
            const vm = (v0 + v1) * 0.5;

            const pt = (u, v) => rotAndProj(
              (R + r * Math.cos(v)) * Math.cos(u),
              r * Math.sin(v),
              (R + r * Math.cos(v)) * Math.sin(u),
              rx, ry, s, cx, cy
            );
            const p0 = pt(u0, v0), p1 = pt(u1, v0), p2 = pt(u1, v1), p3 = pt(u0, v1);
            // Analytical normal rotated with same rx/ry
            const nx0 = Math.cos(vm) * Math.cos(um);
            const ny0 = Math.sin(vm);
            const nz0 = Math.cos(vm) * Math.sin(um);
            const n1x = nx0 * Math.cos(ry) - nz0 * Math.sin(ry);
            const n1z = nx0 * Math.sin(ry) + nz0 * Math.cos(ry);
            const n2y = ny0 * Math.cos(rx) - n1z * Math.sin(rx);
            const n2z = ny0 * Math.sin(rx) + n1z * Math.cos(rx);
            quads.push({
              pts: [p0, p1, p2, p3],
              z: (p0.z + p1.z + p2.z + p3.z) * 0.25,
              nx: n1x, ny: n2y, nz: n2z,
              t: i / U,
            });
          }
        }
        quads.sort((a, b) => a.z - b.z);
        for (const q of quads) {
          if (q.nz < -0.18) continue;
          const diff = Math.max(0, q.nx * lx + q.ny * ly + q.nz * lz);
          const spec = Math.pow(Math.max(0, q.nz * 0.8 + diff * 0.5 - 0.15), 7);
          const rim = Math.pow(1 - Math.max(0, q.nz), 2.4);

          const cr = Math.round((isLight ? 16 : 12) + diff * 48 + rim * 185 + spec * 240);
          const cg = Math.round((isLight ? 60 : 32) + diff * 165 + rim * 38 + spec * 240);
          const cb = Math.round((isLight ? 130 : 72) + diff * 200 + rim * 165 + spec * 255);

          ctx.beginPath();
          ctx.moveTo(q.pts[0].sx, q.pts[0].sy);
          ctx.lineTo(q.pts[1].sx, q.pts[1].sy);
          ctx.lineTo(q.pts[2].sx, q.pts[2].sy);
          ctx.lineTo(q.pts[3].sx, q.pts[3].sy);
          ctx.closePath();
          ctx.fillStyle = `rgba(${Math.min(255, cr)}, ${Math.min(255, cg)}, ${Math.min(255, cb)}, 0.94)`;
          ctx.fill();
          ctx.strokeStyle = isLight
            ? "rgba(255,255,255,0.16)"
            : `rgba(0, 240, 255, ${(0.08 + rim * 0.25).toFixed(2)})`;
          ctx.lineWidth = 0.5;
          ctx.stroke();
        }
      }

      // 02 // Precision Luminous Double Helix
      if (helixC) {
        tH += 0.017 * helixC.speedMult;
        const { ctx } = helixC;
        const w = helixC.w(), h = helixC.h();
        ctx.clearRect(0, 0, w, h);
        const cx = w / 2, cy = h / 2, s = Math.min(w, h) * 0.30;
        drawSubtleFloor(ctx, cx, cy, w, h, isLight ? "rgba(190,24,93,0.12)" : "rgba(255,42,157,0.16)");

        // Hairline center axis
        ctx.strokeStyle = isLight ? "rgba(20,22,24,0.12)" : "rgba(255,255,255,0.1)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(w * 0.1, cy); ctx.lineTo(w * 0.9, cy);
        ctx.stroke();

        const steps = 26;
        const items = [];
        const strandA = [];
        const strandB = [];
        for (let i = 0; i < steps; i++) {
          const norm = i / (steps - 1);
          const x = (norm - 0.5) * 4.55;
          const a = norm * Math.PI * 3.0 + tH;
          const p1 = rotAndProj(x, Math.sin(a) * 0.72, Math.cos(a) * 0.72, 0.16, 0.08, s, cx, cy);
          const p2 = rotAndProj(x, Math.sin(a + Math.PI) * 0.72, Math.cos(a + Math.PI) * 0.72, 0.16, 0.08, s, cx, cy);
          strandA.push(p1);
          strandB.push(p2);
          items.push({ type: "rung", p1, p2, z: (p1.z + p2.z) * 0.5 });
          items.push({ type: "node", p: p1, z: p1.z, color: isLight ? "#026dcc" : "#00f0ff" });
          items.push({ type: "node", p: p2, z: p2.z, color: isLight ? "#be185d" : "#ff2a9d" });
        }

        // Smooth glowing backbone ribbons
        const drawRibbon = (pts, color) => {
          ctx.beginPath();
          pts.forEach((p, idx) => idx === 0 ? ctx.moveTo(p.sx, p.sy) : ctx.lineTo(p.sx, p.sy));
          ctx.strokeStyle = color;
          ctx.lineWidth = 2.0;
          ctx.shadowColor = color;
          ctx.shadowBlur = isLight ? 0 : 10;
          ctx.stroke();
          ctx.shadowBlur = 0;
        };
        drawRibbon(strandA, isLight ? "rgba(2,109,204,0.65)" : "rgba(0,240,255,0.75)");
        drawRibbon(strandB, isLight ? "rgba(190,24,93,0.62)" : "rgba(255,42,157,0.75)");

        items.sort((a, b) => a.z - b.z);
        for (const it of items) {
          if (it.type === "rung") {
            const alpha = 0.14 + (it.z + 1) * 0.2;
            ctx.strokeStyle = isLight
              ? `rgba(20, 22, 24, ${alpha.toFixed(2)})`
              : `rgba(220, 232, 255, ${alpha.toFixed(2)})`;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(it.p1.sx, it.p1.sy); ctx.lineTo(it.p2.sx, it.p2.sy);
            ctx.stroke();
          } else {
            const depth = (it.z + 1) * 0.5;
            const nr = 2.1 + depth * 2.5;
            const g = ctx.createRadialGradient(it.p.sx - nr * 0.3, it.p.sy - nr * 0.3, 0.3, it.p.sx, it.p.sy, nr);
            g.addColorStop(0, "#ffffff");
            g.addColorStop(0.55, it.color);
            g.addColorStop(1, "rgba(0,0,0,0.2)");
            ctx.globalAlpha = 0.45 + depth * 0.55;
            ctx.beginPath();
            ctx.arc(it.p.sx, it.p.sy, nr, 0, Math.PI * 2);
            ctx.fillStyle = g;
            ctx.fill();
            ctx.globalAlpha = 1;
          }
        }
      }

      // 03 // Dual-Shell Chrome Octahedron Crystal
      if (octaC) {
        tO += 0.013 * octaC.speedMult;
        const { ctx } = octaC;
        const w = octaC.w(), h = octaC.h();
        ctx.clearRect(0, 0, w, h);
        const cx = w / 2, cy = h / 2 - 1, s = Math.min(w, h) * 0.39;
        drawSubtleFloor(ctx, cx, cy, w, h, isLight ? "rgba(109,40,217,0.14)" : "rgba(157,78,221,0.2)");

        // Orbital reticle ring
        ctx.strokeStyle = isLight ? "rgba(109,40,217,0.22)" : "rgba(0,240,255,0.24)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.ellipse(cx, cy, s * 1.18, s * 0.32, -0.18, 0, Math.PI * 2);
        ctx.stroke();

        const rawV = [[0, -1.16, 0], [0.96, 0, 0], [0, 0, 0.96], [-0.96, 0, 0], [0, 0, -0.96], [0, 1.16, 0]];
        const faceIdx = [[0,1,2],[0,2,3],[0,3,4],[0,4,1],[5,2,1],[5,3,2],[5,4,3],[5,1,4]];

        const drawCrystal = (scaleMul, ry, rx, inner) => {
          const vs = rawV.map(([x, y, z]) => rotAndProj(x * scaleMul, y * scaleMul, z * scaleMul, rx, ry, s, cx, cy));
          const fs = faceIdx.map((idx) => {
            const a = vs[idx[0]], b = vs[idx[1]], c = vs[idx[2]];
            const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z;
            const vx = c.x - a.x, vy = c.y - a.y, vz = c.z - a.z;
            let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
            const l = Math.hypot(nx, ny, nz) || 1;
            return { a, b, c, z: (a.z + b.z + c.z) / 3, nx: nx / l, ny: ny / l, nz: nz / l };
          }).sort((p, q) => p.z - q.z);

          const lx = -0.45, ly = -0.62, lz = 0.64;
          fs.forEach((f, i) => {
            const diff = Math.max(0, Math.abs(f.nx * lx + f.ny * ly + f.nz * lz));
            const spec = Math.pow(Math.max(0, Math.abs(f.nz) * 0.8 + diff * 0.4 - 0.1), 6);
            ctx.beginPath();
            ctx.moveTo(f.a.sx, f.a.sy); ctx.lineTo(f.b.sx, f.b.sy); ctx.lineTo(f.c.sx, f.c.sy);
            ctx.closePath();
            if (inner) {
              ctx.fillStyle = `rgba(255, 42, 157, ${(0.35 + diff * 0.5).toFixed(2)})`;
              ctx.strokeStyle = "rgba(255, 255, 255, 0.72)";
              ctx.lineWidth = 0.8;
            } else {
              const r = Math.round(18 + diff * 75 + spec * 200);
              const g = Math.round(35 + diff * 135 + spec * 210);
              const bl = Math.round(92 + diff * 160 + spec * 255);
              ctx.fillStyle = `rgba(${Math.min(255, r)}, ${Math.min(255, g)}, ${Math.min(255, bl)}, ${(i % 2 === 0 ? 0.36 : 0.24)})`;
              ctx.strokeStyle = isLight ? "rgba(20,22,24,0.5)" : "rgba(0, 240, 255, 0.72)";
              ctx.lineWidth = 1;
            }
            ctx.fill();
            ctx.stroke();
          });
        };

        // Inner glowing magenta core counter-rotating inside outer glass chrome shell
        drawCrystal(0.46, -tO * 1.4, 0.35, true);
        drawCrystal(1.0, tO, 0.42 + Math.sin(tO * 0.6) * 0.1, false);
      }

      requestAnimationFrame(loop);
    }

    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      requestAnimationFrame(loop);
    } else {
      loop();
    }
  }

  /* ==================== Interactive 3D Perspective Background Grid ==================== */
  function initBg3DGrid() {
    const canvas = $("bg-3d-grid");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    let w = window.innerWidth;
    let h = window.innerHeight;

    const resize = () => {
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener("resize", resize);

  let mx = 0, my = 0, tx = 0, ty = 0, zOff = 0, lastScrollY = window.scrollY;
    window.addEventListener("pointermove", (e) => {
      tx = (e.clientX / Math.max(1, w) - 0.5) * 2;
      ty = (e.clientY / Math.max(1, h) - 0.5) * 2;
    }, { passive: true });

    // Subtle floating depth-sorted circuit dot-matrix particles
    const dots = Array.from({ length: 42 }, (_, i) => ({
      x: ((i * 73) % 100) / 100 * 2 - 1,
      y: ((i * 41) % 100) / 100 * 1.4 - 0.7,
      z: 0.2 + ((i * 29) % 100) / 100 * 1.8,
      hue: i % 3 === 0 ? "cyan" : (i % 3 === 1 ? "violet" : "magenta"),
    }));

    // Racing energy data-packets along the 3D grid rails
    const packets = Array.from({ length: 14 }, (_, i) => ({
      col: (i % 9) * 2 - 8,
      z: 0.8 + ((i * 1.7) % 10),
      speed: 0.045 + (i % 4) * 0.022,
      sign: i % 2 === 0 ? 1 : -1,
      color: i % 3 === 0 ? "#00f0ff" : (i % 3 === 1 ? "#ff2a9d" : "#a855f7"),
    }));

    // Subtle far-background digital rain columns (low opacity, non-distracting)
    const rainCols = Array.from({ length: 18 }, (_, i) => ({
      x: (i + 0.5) / 18,
      y: Math.random(),
      speed: 0.0014 + (i % 5) * 0.0005,
      char: HEX_CHARS[i % HEX_CHARS.length],
      swapTick: 0,
    }));

    // Click-anywhere expanding shockwave ripples
    const ripples = [];
    window.addEventListener("pointerdown", (e) => {
      ripples.push({ x: e.clientX, y: e.clientY, r: 8, alpha: 0.72 });
      if (ripples.length > 4) ripples.shift();
    }, { passive: true });

    function drawPlane(horizonY, vpX, sign, isLight) {
      const cols = 16;
      const rows = 14;
      const maxDepth = 12;
      const fov = Math.min(w, h) * 0.56;
      const planeDist = h * 0.42;

      const projPt = (gx, gz) => {
        const scale = fov / Math.max(0.4, gz);
        return {
          x: vpX + gx * scale,
          y: horizonY + sign * planeDist * (1 / Math.max(0.4, gz)) * 1.25,
          scale,
        };
      };

      // Longitudinal perspective rays
      ctx.lineWidth = 1;
      for (let c = -cols; c <= cols; c++) {
        const near = projPt(c * 0.9, 0.7);
        const far = projPt(c * 0.9, maxDepth);
        const grad = ctx.createLinearGradient(near.x, near.y, far.x, far.y);
        if (isLight) {
          grad.addColorStop(0, "rgba(2, 109, 204, 0.14)");
          grad.addColorStop(1, "rgba(2, 109, 204, 0)");
        } else {
          const isEdge = Math.abs(c) % 4 === 0;
          grad.addColorStop(0, isEdge ? "rgba(157, 78, 221, 0.36)" : "rgba(0, 240, 255, 0.16)");
          grad.addColorStop(0.55, "rgba(157, 78, 221, 0.10)");
          grad.addColorStop(1, "rgba(0, 0, 0, 0)");
        }
        ctx.strokeStyle = grad;
        ctx.beginPath();
        ctx.moveTo(near.x, near.y);
        ctx.lineTo(far.x, far.y);
        ctx.stroke();
      }

      // Receding horizontal grid lines moving softly toward viewer
      for (let r = 0; r < rows; r++) {
        const gz = ((r - zOff + rows) % rows) * (maxDepth / rows) + 0.65;
        const alpha = Math.max(0, 1 - gz / maxDepth);
        const left = projPt(-cols * 0.9, gz);
        const right = projPt(cols * 0.9, gz);
        ctx.strokeStyle = isLight
          ? `rgba(20, 22, 24, ${(alpha * 0.08).toFixed(3)})`
          : (r % 3 === 0
              ? `rgba(255, 42, 157, ${(alpha * 0.22).toFixed(3)})`
              : `rgba(0, 240, 255, ${(alpha * 0.15).toFixed(3)})`);
        ctx.lineWidth = r % 3 === 0 ? 1.1 : 0.75;
        ctx.beginPath();
        ctx.moveTo(left.x, left.y);
        ctx.lineTo(right.x, right.y);
        ctx.stroke();
      }
    }

    function frame() {
      const isLight = document.documentElement.getAttribute("data-theme") === "light";
      mx += (tx - mx) * 0.05;
      my += (ty - my) * 0.05;
      const curScroll = window.scrollY;
      const scrollBoost = Math.min(0.18, Math.abs(curScroll - lastScrollY) * 0.0022);
      lastScrollY += (curScroll - lastScrollY) * 0.14;
      zOff = (zOff + 0.012 + scrollBoost) % 14;

      ctx.clearRect(0, 0, w, h);

      const vpX = w * 0.5 + mx * w * 0.09;
      const horizonY = h * 0.48 + my * h * 0.06 - Math.min(1, curScroll / 900) * h * 0.08;

      // Soft blinding white -> cyan/magenta hyperspace horizon core glow
      const hg = ctx.createRadialGradient(vpX, horizonY, 6, vpX, horizonY, Math.max(w, h) * 0.56);
      if (isLight) {
        hg.addColorStop(0, "rgba(255, 255, 255, 0.55)");
        hg.addColorStop(0.2, "rgba(2, 109, 204, 0.1)");
        hg.addColorStop(1, "rgba(239, 239, 235, 0)");
      } else {
        hg.addColorStop(0, "rgba(255, 255, 255, 0.34)");
        hg.addColorStop(0.08, "rgba(255, 42, 157, 0.28)");
        hg.addColorStop(0.22, "rgba(157, 78, 221, 0.22)");
        hg.addColorStop(0.5, "rgba(0, 240, 255, 0.08)");
        hg.addColorStop(1, "rgba(3, 2, 8, 0)");
      }
      ctx.fillStyle = hg;
      ctx.fillRect(0, 0, w, h);

      // Interactive 3D perspective floor + subtle ceiling echo
      drawPlane(horizonY, vpX, 1, isLight);
      drawPlane(horizonY, vpX, -1, isLight);

      // Scroll-driven Cyberpunk Portal Dive (0 at hero -> 1 flying past viewer)
      const portalRaw = Math.max(0, Math.min(1, curScroll / 680));
      const portalScale = 1 + Math.pow(portalRaw, 1.75) * 6.8;
      const portalAlpha = portalRaw < 0.72 ? 1 : Math.max(0, 1 - (portalRaw - 0.72) / 0.28);

      if (portalAlpha > 0.02) {
        const pt = performance.now() * 0.001;
        const spinBoost = 1 + portalRaw * 3.8;
        ctx.save();
        ctx.translate(vpX, horizonY);
        ctx.globalAlpha = portalAlpha * (isLight ? 0.55 : 0.92);

        // Glowing chromatic iris core
        const baseCoreR = 115 * portalScale;
        const iris = ctx.createRadialGradient(0, 0, baseCoreR * 0.12, 0, 0, baseCoreR * 1.15);
        if (isLight) {
          iris.addColorStop(0, "rgba(2, 109, 204, 0.12)");
          iris.addColorStop(0.55, "rgba(190, 24, 93, 0.08)");
          iris.addColorStop(1, "rgba(239, 239, 235, 0)");
        } else {
          iris.addColorStop(0, `rgba(0, 240, 255, ${(0.06 + portalRaw * 0.18).toFixed(3)})`);
          iris.addColorStop(0.45, "rgba(157, 78, 221, 0.16)");
          iris.addColorStop(0.75, "rgba(255, 42, 157, 0.12)");
          iris.addColorStop(1, "rgba(3, 2, 8, 0)");
        }
        ctx.fillStyle = iris;
        ctx.beginPath();
        ctx.arc(0, 0, baseCoreR * 1.15, 0, Math.PI * 2);
        ctx.fill();

        // Layer 1: Outer segmented cyan tech gate ring with radial ticks
        const rOuter = 148 * portalScale;
        ctx.save();
        ctx.rotate(pt * 0.22 * spinBoost);
        ctx.strokeStyle = isLight ? "#026dcc" : "#00f0ff";
        ctx.lineWidth = Math.max(1.2, 1.8 * Math.min(2.2, portalScale));
        ctx.shadowColor = isLight ? "transparent" : "#00f0ff";
        ctx.shadowBlur = 16;
        for (let s = 0; s < 4; s++) {
          const a0 = s * (Math.PI / 2) + 0.16;
          ctx.beginPath();
          ctx.arc(0, 0, rOuter, a0, a0 + Math.PI / 2 - 0.32);
          ctx.stroke();
        }
        ctx.shadowBlur = 0;
        // Crisp radial gate tick marks
        ctx.lineWidth = 1;
        for (let t = 0; t < 36; t++) {
          const a = (t / 36) * Math.PI * 2;
          const len = t % 3 === 0 ? 12 : 6;
          const ti = rOuter - len * Math.min(2, portalScale * 0.8);
          ctx.globalAlpha = portalAlpha * (t % 3 === 0 ? 0.85 : 0.38);
          ctx.beginPath();
          ctx.moveTo(Math.cos(a) * ti, Math.sin(a) * ti);
          ctx.lineTo(Math.cos(a) * (rOuter + 2), Math.sin(a) * (rOuter + 2));
          ctx.stroke();
        }
        ctx.restore();

        // Layer 2: Counter-rotating magenta dashed energy ring
        const rMid = 108 * portalScale;
        ctx.save();
        ctx.rotate(-pt * 0.38 * spinBoost);
        ctx.strokeStyle = isLight ? "#be185d" : "#ff2a9d";
        ctx.lineWidth = Math.max(1.4, 2.2 * Math.min(2, portalScale));
        ctx.shadowColor = isLight ? "transparent" : "#ff2a9d";
        ctx.shadowBlur = 18;
        ctx.setLineDash([28 * Math.min(2.5, portalScale), 16 * Math.min(2.5, portalScale)]);
        ctx.beginPath();
        ctx.arc(0, 0, rMid, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.shadowBlur = 0;
        ctx.restore();

        // Layer 3: Inner octagonal cyber aperture iris
        const rInner = 70 * portalScale;
        ctx.save();
        ctx.rotate(pt * 0.65 * spinBoost);
        ctx.strokeStyle = isLight ? "#6d28d9" : "#f8f9fa";
        ctx.lineWidth = Math.max(1, 1.5 * Math.min(2, portalScale));
        ctx.globalAlpha = portalAlpha * 0.65;
        ctx.beginPath();
        for (let i = 0; i <= 8; i++) {
          const a = (i / 8) * Math.PI * 2;
          const px = Math.cos(a) * rInner;
          const py = Math.sin(a) * rInner;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
        ctx.restore();

        ctx.restore();
      }

      // Subtle far-background digital rain hex glyphs
      if (!isLight) {
        ctx.font = "600 10px 'JetBrains Mono', ui-monospace, monospace";
        for (const col of rainCols) {
          col.y += col.speed;
          if (col.y > 1.08) col.y = -0.08;
          col.swapTick += 1;
          if (col.swapTick % 24 === 0) {
            col.char = HEX_CHARS[Math.floor(Math.random() * HEX_CHARS.length)];
          }
          const rx = col.x * w;
          const ry = col.y * h;
          ctx.fillStyle = "rgba(0, 240, 255, 0.075)";
          ctx.fillText(col.char, rx, ry);
          ctx.fillStyle = "rgba(255, 42, 157, 0.045)";
          ctx.fillText(HEX_CHARS[(col.char.charCodeAt(0) + 3) % 16], rx, ry - 16);
        }
      }

      // Racing luminous data-packets streaking along the 3D grid rails
      const fovP = Math.min(w, h) * 0.56;
      const planeDistP = h * 0.42;
      for (const pk of packets) {
        pk.z -= pk.speed + scrollBoost * 1.4;
        if (pk.z < 0.65) pk.z = 12;
        const s1 = fovP / Math.max(0.4, pk.z);
        const s2 = fovP / Math.max(0.4, pk.z + 0.55);
        const x1 = vpX + pk.col * 0.9 * s1;
        const y1 = horizonY + pk.sign * planeDistP * (1 / Math.max(0.4, pk.z)) * 1.25;
        const x2 = vpX + pk.col * 0.9 * s2;
        const y2 = horizonY + pk.sign * planeDistP * (1 / Math.max(0.4, pk.z + 0.55)) * 1.25;
        ctx.strokeStyle = isLight ? "rgba(2, 109, 204, 0.25)" : pk.color;
        ctx.lineWidth = 1.6;
        ctx.globalAlpha = Math.max(0, 1 - pk.z / 12) * 0.72;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      // Floating 3D dot-matrix particles
      for (const d of dots) {
        d.z -= 0.0028;
        if (d.z < 0.2) d.z = 2.0;
        const p = 1.1 / d.z;
        const sx = vpX + (d.x - mx * 0.25) * w * 0.48 * p;
        const sy = horizonY + (d.y - my * 0.18) * h * 0.42 * p;
        const sz = Math.max(1, 2.2 * p);
        const alpha = Math.min(0.65, (2.0 - d.z) * 0.38);
        ctx.fillStyle = isLight
          ? `rgba(2, 109, 204, ${(alpha * 0.45).toFixed(2)})`
          : (d.hue === "cyan"
              ? `rgba(0, 240, 255, ${alpha.toFixed(2)})`
              : (d.hue === "magenta"
                  ? `rgba(255, 42, 157, ${alpha.toFixed(2)})`
                  : `rgba(157, 78, 221, ${alpha.toFixed(2)})`));
        ctx.fillRect(sx, sy, sz, sz);
      }

      // Click-anywhere expanding shockwave ripples
      for (let i = ripples.length - 1; i >= 0; i--) {
        const rp = ripples[i];
        rp.r += 5.5;
        rp.alpha *= 0.94;
        if (rp.alpha < 0.02) {
          ripples.splice(i, 1);
          continue;
        }
        ctx.beginPath();
        ctx.arc(rp.x, rp.y, rp.r, 0, Math.PI * 2);
        ctx.strokeStyle = isLight
          ? `rgba(2, 109, 204, ${rp.alpha.toFixed(3)})`
          : `rgba(0, 240, 255, ${rp.alpha.toFixed(3)})`;
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(rp.x, rp.y, rp.r * 0.72, 0, Math.PI * 2);
        ctx.strokeStyle = isLight
          ? `rgba(190, 24, 93, ${(rp.alpha * 0.65).toFixed(3)})`
          : `rgba(255, 42, 157, ${(rp.alpha * 0.7).toFixed(3)})`;
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      requestAnimationFrame(frame);
    }

    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      requestAnimationFrame(frame);
    } else {
      frame();
    }
  }

  /* ==================== Hacker Numeric Transitions (Digit-Roll + Live Hex Bus) ==================== */
  const HEX_CHARS = "0123456789ABCDEF";
  function randomHex(len = 4) {
    let s = "";
    for (let i = 0; i < len; i++) s += HEX_CHARS[Math.floor(Math.random() * HEX_CHARS.length)];
    return s;
  }

  function decodeNumbers(el, finalText, duration = 460) {
    if (!el || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      if (el) el.textContent = finalText;
      return;
    }
    const start = performance.now();
    function tick(now) {
      const p = Math.min(1, (now - start) / duration);
      let out = "";
      for (let i = 0; i < finalText.length; i++) {
        const ch = finalText[i];
        if (/[0-9A-Za-z]/.test(ch) && i >= Math.floor(p * finalText.length)) {
          out += /[0-9]/.test(ch)
            ? String(Math.floor(Math.random() * 10))
            : HEX_CHARS[Math.floor(Math.random() * HEX_CHARS.length)];
        } else {
          out += ch;
        }
      }
      el.textContent = out;
      if (p < 1) requestAnimationFrame(tick);
      else el.textContent = finalText;
    }
    requestAnimationFrame(tick);
  }

  function initHackerTelemetry() {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const streamEl = $("hacker-stream-text");
    const leftRail = $("rail-hex-left");
    const rightRail = $("rail-hex-right");
    let pkt = 491;

    const updateBus = () => {
      pkt = (pkt + Math.floor(Math.random() * 7 + 1)) % 9999;
      if (streamEl) {
        streamEl.textContent = `0x${randomHex(4)} · ${randomHex(2)} ${randomHex(2)} · ${String(Math.floor(Math.random() * 900 + 100))} · CRC:${randomHex(2)}`;
      }
      if (leftRail) leftRail.textContent = `0x${randomHex(4)}`;
      if (rightRail) rightRail.textContent = `PKT.${String(pkt).padStart(4, "0")}`;
    };
    updateBus();
    setInterval(updateBus, 240);
  }

  /* ==================== Advanced Web Motion: Scroll-Reveal, Parallax & Magnetic CTAs ==================== */
  function initAdvancedMotion() {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) return;

    // 1. Staggered IntersectionObserver 3D scroll reveal + section heading & numeric decode
    const targets = document.querySelectorAll(".explorer-card, .artifact-card, .manifest-cell, .callout-info, .closing-card");
    targets.forEach((el, idx) => {
      el.classList.add("sr-item");
      el.style.transitionDelay = `${(idx % 3) * 80}ms`;
    });
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("sr-visible");
            const h2 = entry.target.querySelector("h2");
            if (h2 && !h2.dataset.decoded) {
              h2.dataset.decoded = "1";
              const orig = h2.textContent.trim();
              scrambleText(h2, orig, 420);
            }
            const mNum = entry.target.querySelector(".manifest-num");
            if (mNum && !mNum.dataset.decoded) {
              mNum.dataset.decoded = "1";
              decodeNumbers(mNum, mNum.textContent.trim(), 520);
            }
            const readout = entry.target.querySelector("#explorer-score-badge");
            if (readout && !readout.dataset.decoded) {
              readout.dataset.decoded = "1";
              decodeNumbers(readout, readout.textContent.trim(), 580);
            }
            io.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.12 }
    );
    targets.forEach((el) => io.observe(el));

    // Also decode the big echo section title once when scrolled into view
    const echoHeading = $("pillars-title");
    if (echoHeading) {
      const echoIo = new IntersectionObserver(
        (entries) => {
          if (entries[0]?.isIntersecting) {
            const orig = echoHeading.textContent.trim();
            scrambleText(echoHeading, orig, 480);
            echoIo.disconnect();
          }
        },
        { threshold: 0.25 }
      );
      echoIo.observe(echoHeading);
    }

    // 2. Scroll-linked CSS vars (--scroll-y, --scroll-p) + live Sector HUD with hex transition
    const sectorHud = $("sector-hud");
    const sectorHex = $("sector-hex");
    const sectorLabel = $("sector-label");
    const sectorPct = $("sector-pct");
    let lastSector = "";
    const updateScrollVar = () => {
      const y = window.scrollY;
      const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      const ratio = Math.max(0, Math.min(1, y / max));
      const heroProgress = Math.max(0, Math.min(1, y / 520));
      document.documentElement.style.setProperty("--scroll-y", String(Math.min(600, y)));
      document.documentElement.style.setProperty("--scroll-p", heroProgress.toFixed(3));

      if (sectorHud && sectorLabel && sectorPct) {
        sectorHud.classList.toggle("visible", y > 80 && !views.landing.hidden);
        sectorPct.textContent = `${String(Math.round(ratio * 100)).padStart(2, "0")}%`;
        let nextSector = "SEC.04 // SPECS";
        if (ratio < 0.22) nextSector = "SEC.01 // HERO";
        else if (ratio < 0.5) nextSector = "SEC.02 // MATRIX";
        else if (ratio < 0.78) nextSector = "SEC.03 // MODULES";
        if (nextSector !== lastSector) {
          lastSector = nextSector;
          if (sectorHex) decodeNumbers(sectorHex, `0x${randomHex(4)}`, 260);
          decodeNumbers(sectorLabel, nextSector, 320);
        }
      }
    };
    window.addEventListener("scroll", updateScrollVar, { passive: true });
    updateScrollVar();

    // 3. Magnetic pull on primary buttons
    document.querySelectorAll(".btn-primary").forEach((btn) => {
      btn.classList.add("btn-magnetic");
      btn.addEventListener("pointermove", (e) => {
        if (btn.disabled) return;
        const r = btn.getBoundingClientRect();
        const dx = (e.clientX - (r.left + r.width / 2)) * 0.18;
        const dy = (e.clientY - (r.top + r.height / 2)) * 0.22;
        btn.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)`;
      });
      btn.addEventListener("pointerleave", () => {
        btn.style.transform = "";
      });
    });
  }

  /* ==================== Forensics Lab & Platform Takedown Generator ==================== */
  function initForensicsLab() {
    const fileInput = $("fx-file-input");
    const chooseBtn = $("fx-btn-choose");
    const inspectBtn = $("fx-btn-inspect");
    const elaBtn = $("fx-btn-ela");
    const scrubBtn = $("fx-btn-scrub");
    const errBox = $("fx-error");
    if (!fileInput || !chooseBtn) return;

    let fxFile = null;
    let lastSha256 = "";

    const setFxError = (title, msg) => {
      if (!msg) { errBox.hidden = true; return; }
      $("fx-error-title").textContent = title;
      $("fx-error-text").textContent = msg;
      errBox.hidden = false;
    };

    chooseBtn.addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", () => {
      const f = fileInput.files?.[0];
      if (!f) return;
      fxFile = f;
      setFxError(null, null);
      $("fx-filename").textContent = f.name;
      $("fx-filemeta").textContent = `${formatBytes(f.size)} · Ready for Inspect, ELA Heatmap, or Metadata Scrub`;
      inspectBtn.disabled = false;
      elaBtn.disabled = false;
      scrubBtn.disabled = false;
    });

    // Operation 1: SHA-256 & Metadata Inspector
    inspectBtn.addEventListener("click", async () => {
      if (!fxFile) return;
      setFxError(null, null);
      inspectBtn.disabled = true;
      inspectBtn.textContent = "Inspecting…";
      const fd = new FormData();
      fd.append("file", fxFile);
      try {
        const res = await fetch("/api/v1/forensics/inspect", { method: "POST", body: fd });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setFxError("Inspection failed", data.error?.message || `HTTP ${res.status}`);
          return;
        }
        lastSha256 = data.hashes?.sha256 || "";
        $("fx-sha256").textContent = lastSha256 || "—";
        $("fx-md5").textContent = data.hashes?.md5 || "—";
        $("fx-gps-warning").hidden = !data.privacy?.gps_present;

        const fg = $("fx-file-grid");
        fg.innerHTML = "";
        const fi = data.file_info || {};
        appendMetaItem(fg, "Format", fi.format || "—");
        appendMetaItem(fg, "Dimensions", `${fi.width} × ${fi.height} px (${fi.megapixels} MP)`);
        appendMetaItem(fg, "Aspect Ratio", fi.aspect_ratio || "—");
        appendMetaItem(fg, "Color Mode", `${fi.color_mode || "—"} · ICC: ${fi.has_icc_profile ? "Yes" : "No"}`);

        const hints = data.software_hints || [];
        $("fx-hints-wrap").hidden = hints.length === 0;
        const hl = $("fx-hints-list");
        hl.innerHTML = "";
        hints.forEach((h) => {
          const span = document.createElement("span");
          span.className = "hint-chip";
          span.textContent = h;
          hl.appendChild(span);
        });

        const tbody = $("fx-meta-tbody");
        tbody.innerHTML = "";
        const rows = data.metadata || [];
        if (rows.length === 0) {
          const tr = document.createElement("tr");
          const td = document.createElement("td");
          td.colSpan = 2;
          td.textContent = "No embedded EXIF or text metadata found (often stripped by social apps or already clean).";
          tr.appendChild(td);
          tbody.appendChild(tr);
        } else {
          rows.forEach((m) => {
            const tr = document.createElement("tr");
            const tdK = document.createElement("td");
            const tdV = document.createElement("td");
            tdK.textContent = m.tag;
            tdV.textContent = m.value;
            tr.append(tdK, tdV);
            tbody.appendChild(tr);
          });
        }
        $("fx-disclaimer").textContent = data.disclaimer || "";
        $("fx-inspect-result").hidden = false;
        showToast("Metadata & SHA-256 extracted");
      } catch {
        setFxError("Network error", "Could not reach forensics endpoint.");
      } finally {
        inspectBtn.disabled = false;
        inspectBtn.textContent = "Inspect & Hash";
      }
    });

    $("fx-copy-sha").addEventListener("click", async () => {
      if (!lastSha256) return;
      try { await navigator.clipboard.writeText(lastSha256); showToast("Copied SHA-256 hash"); }
      catch { showToast("Copy failed"); }
    });

    $("fx-attach-vault").addEventListener("click", () => {
      showView("protect");
      openIncidentForm({
        title: fxFile ? `Evidence Hash: ${fxFile.name}` : "Forensics Evidence",
        category: "Misused Media",
        status: "Open",
        notes: lastSha256 ? `SHA-256: ${lastSha256}` : "",
      });
    });

    // Operation 2: Real ELA Heatmap + Split Curtain
    const elaQ = $("fx-ela-q");
    const runEla = async () => {
      if (!fxFile) return;
      setFxError(null, null);
      elaBtn.disabled = true;
      elaBtn.textContent = "Computing…";
      const q = elaQ ? elaQ.value : "90";
      const fd = new FormData();
      fd.append("file", fxFile);
      try {
        const res = await fetch(`/api/v1/forensics/ela?quality=${encodeURIComponent(q)}`, { method: "POST", body: fd });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setFxError("ELA failed", data.error?.message || `HTTP ${res.status}`);
          return;
        }
        $("fx-orig-img").src = data.original_data_uri;
        $("fx-ela-img").src = data.ela_data_uri;
        $("fx-ela-scale").textContent = String(data.scale_factor ?? 15);
        const st = data.stats || {};
        const sg = $("fx-ela-stats");
        sg.innerHTML = "";
        appendMetaItem(sg, "Mean Diff", String(st.mean_diff));
        appendMetaItem(sg, "Std Dev", String(st.std_diff));
        appendMetaItem(sg, "Max Diff", `${st.max_diff} / 255`);
        appendMetaItem(sg, "High-Diff Area", `${st.high_diff_pct}%`);
        $("fx-ela-note").textContent = data.note || "";
        $("fx-ela-result").hidden = false;
        showToast("ELA heatmap generated");
      } catch {
        setFxError("Network error", "Could not reach ELA endpoint.");
      } finally {
        elaBtn.disabled = false;
        elaBtn.textContent = "Run ELA Heatmap";
      }
    };
    elaBtn.addEventListener("click", runEla);
    if (elaQ) {
      elaQ.addEventListener("input", () => { $("fx-ela-q-label").textContent = elaQ.value; });
      elaQ.addEventListener("change", () => { if (!$("fx-ela-result").hidden) runEla(); });
    }

    const curtainSlider = $("curtain-slider");
    if (curtainSlider) {
      const updateCurtain = () => {
        const pct = `${curtainSlider.value}%`;
        $("curtain-top-wrap").style.width = pct;
        $("curtain-divider").style.left = pct;
      };
      curtainSlider.addEventListener("input", updateCurtain);
      updateCurtain();
    }

    // Operation 3: Privacy Scrubber (EXIF Stripper Download)
    scrubBtn.addEventListener("click", async () => {
      if (!fxFile) return;
      setFxError(null, null);
      scrubBtn.disabled = true;
      scrubBtn.textContent = "Scrubbing…";
      const fd = new FormData();
      fd.append("file", fxFile);
      try {
        const res = await fetch("/api/v1/forensics/scrub", { method: "POST", body: fd });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          setFxError("Scrub failed", data.error?.message || `HTTP ${res.status}`);
          return;
        }
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `clean-${fxFile.name}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        showToast("Clean metadata-free copy downloaded");
      } catch {
        setFxError("Network error", "Could not reach scrub endpoint.");
      } finally {
        scrubBtn.disabled = false;
        scrubBtn.textContent = "Scrub & Download";
      }
    });

    // Platform Takedown Draft Generator (Identity Vault)
    const genBtn = $("btn-gen-draft");
    const copyBtn = $("btn-copy-draft");
    const outTa = $("td-output");
    if (genBtn && outTa) {
      genBtn.addEventListener("click", () => {
        const platform = $("td-platform").value;
        const issue = $("td-type").value;
        const url = $("td-url").value.trim() || "[Insert profile or post URL]";
        const ref = $("td-ref").value.trim() || "[Optional Report ID / SHA-256 hash]";
        const dateStr = new Date().toISOString().slice(0, 10);
        outTa.value = [
          `Subject: ${issue} Report — ${platform}`,
          `Date: ${dateStr}`,
          ``,
          `Hello ${platform} Trust & Safety Team,`,
          ``,
          `I am submitting a report regarding suspected ${issue.toLowerCase()} involving my identity or personal media at the following location:`,
          `URL / Handle: ${url}`,
          ``,
          `Reference / Evidence Integrity ID: ${ref}`,
          ``,
          `This content was posted without my authorization and may mislead viewers. I have retained local notes and timestamps for verification if required. Please review this submission under your impersonation and non-consensual media policies.`,
          ``,
          `Thank you,`,
          `[Your Name / Account Handle]`,
        ].join("\n");
        outTa.hidden = false;
        copyBtn.hidden = false;
        showToast("Takedown draft ready");
      });
      copyBtn.addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(outTa.value); showToast("Draft copied to clipboard"); }
        catch { showToast("Copy failed"); }
      });
    }
  }

  /* ==================== Cyber Awareness Academy (Lessons + Verified 2024 Charts) ==================== */
  const STORAGE_LESSONS = "minervaai_lessons_v1";
  const ACADEMY_LESSONS = [
    {
      id: "detectors",
      num: "01",
      tag: "AI MEDIA LITERACY",
      readTime: "5 MIN READ",
      level: "FOUNDATION",
      title: "How AI Detectors Work — and Why They Can Fail",
      subtitle: "Understand neural likelihood scores, false positives, compression drift, and how to combine automated tools with human verification.",
      points: [
        "AI detectors measure statistical similarity to training generators — never forensic 'proof'.",
        "Compression, screenshots, filters, and unseen models cause both false positives and false negatives.",
        "Always triangulate with reverse-source context, dates, metadata, and corroborating outlets.",
      ],
      stat: {
        source: "// MINERVAAI INTERPRETATION GUIDE",
        value: "0.00 → 1.00",
        caption: "A model score is a continuous output relative to a threshold (0.50), not a legal certainty percentage. Scores near 0.35–0.65 are high-uncertainty zones.",
        unit: "%",
        bars: [
          { label: "0.0–0.15", value: 15, color: "#00f5a0" },
          { label: "0.16–0.49", value: 49, color: "#00f0ff" },
          { label: "0.50–0.84", value: 84, color: "#ffb703" },
          { label: "0.85–1.00", value: 100, color: "#ff2a9d" },
        ],
      },
      sections: [
        {
          heading: "What actually happens inside a detector",
          body: [
            "Modern vision detectors like abacusai/Smaug-AI-Image-Detector (439M parameters) encode an image into high-dimensional visual embeddings and estimate whether its micro-textures, lighting gradients, and frequency distributions resemble AI-generated datasets more closely than real camera photos.",
            "In MinervaAI's CPU-friendly configuration, the image is center-cropped to a 528×528 patch (crops=1) and scored in memory. That means it inspects representative detail — not necessarily an edited corner outside the central crop.",
          ],
          bullets: [
            "A score of 0.92 means strong similarity to synthetic training patterns — NOT '92% legally proven fake'.",
            "A score of 0.08 means weak similarity to known generators — NOT 'guaranteed authentic'.",
            "A universal detector for every future generator, face swap, or Photoshop edit does not exist.",
          ],
        },
        {
          heading: "Why real photos get falsely flagged (and fakes slip through)",
          body: [
            "Social platforms aggressively strip metadata, resize images, and apply lossy JPEG/WEBP recompression. Over-sharpening, HDR smartphone processing, beauty filters, and studio CGI lighting can all push genuine photos toward higher AI-signal scores.",
          ],
          bullets: [
            "False positive triggers: beauty/portrait mode, heavy denoising, screenshots of screenshots, digital art, heavy color grading.",
            "False negative triggers: newer unseen models, subtle inpainting/background swaps, cropped faces, film-grain overlays.",
            "Best practice: inspect the original highest-resolution file whenever available, and run ELA + Metadata Inspection in Forensics Lab.",
          ],
        },
      ],
      quiz: {
        q: "A detector returns a score of 0.94 on a compressed screenshot of a photo. What is the most accurate conclusion?",
        opts: [
          { text: "It is 100% proven to be AI-generated.", correct: false },
          { text: "It shows strong AI-like patterns, but screenshots and compression require independent verification.", correct: true },
          { text: "The screenshot tool guarantees the file is genuine.", correct: false },
        ],
        feedback: "Exact right — detector scores are probabilistic indicators. Compression, filters, and screenshots can distort signals, so always corroborate with original sources and context.",
      },
      sources: [
        "MinervaAI Detection Lab — live pinned abacusai/Smaug-AI-Image-Detector (c7c95951)",
        "MinervaAI Product Blueprint §4.3 & §7.3 — Responsible AI interpretation principles",
        "NIST AI Risk Management Framework (AI RMF) — transparency & uncertainty communication",
      ],
    },
    {
      id: "metadata",
      num: "02",
      tag: "PRIVACY & METADATA",
      readTime: "4 MIN READ",
      level: "ESSENTIAL",
      title: "Protecting Your Photos, EXIF & Digital Footprint",
      subtitle: "See what invisible data travels inside everyday smartphone images — and when to keep it versus scrub it.",
      points: [
        "Original photos often carry camera model, capture timestamp, editing tags, and GPS coordinates.",
        "Keep untouched originals as evidence with a SHA-256 hash; share scrubbed copies publicly.",
        "Missing metadata does NOT prove tampering — Instagram, X, and WhatsApp strip EXIF automatically.",
      ],
      stat: {
        source: "// FTC CONSUMER SENTINEL 2024",
        value: "38%",
        caption: "Share of fraud reporters in 2024 who experienced actual financial loss — up from 27% in 2023. Reducing exposed personal metadata lowers targeting surface.",
        unit: "%",
        bars: [
          { label: "2023 LOSS", value: 27, color: "#00f0ff" },
          { label: "2024 LOSS", value: 38, color: "#ff2a9d" },
        ],
      },
      sections: [
        {
          heading: "What hides inside EXIF, XMP & PNG text chunks",
          body: [
            "Every unedited JPEG, HEIC, or WEBP taken by a phone or camera can contain structured metadata headers: device make/model, lens aperture, ISO, capture date/time, orientation, software editor tags, and sometimes exact latitude/longitude GPS coordinates.",
            "PNG exports from AI generation tools sometimes embed generation parameters, prompt text, or software signatures (e.g., ComfyUI, Stable Diffusion, Photoshop). Use MinervaAI's Forensics Lab → Inspect & Hash to view them safely.",
          ],
          bullets: [
            "Before posting a photo taken at home, school, or work publicly: use Scrub & Download.",
            "Before reporting a suspicious file as evidence: DO NOT scrub it — copy its SHA-256 hash first.",
            "Remember: metadata can be trivially edited or forged, so it is a supporting clue, never standalone proof.",
          ],
        },
        {
          heading: "Two-copy rule for personal safety",
          body: [
            "Maintain a simple split workflow: store original high-res files privately for your own records, and distribute only metadata-free copies on public social networks, forums, and marketplaces.",
          ],
          bullets: [
            "Step 1: Inspect with Forensics Lab to confirm whether GPSInfo or Software tags exist.",
            "Step 2: Export a clean copy using Scrub & Download (raw RGB re-encode drops all EXIF/XMP/ICC/text).",
            "Step 3: Review album visibility and limit public high-resolution face close-ups where unnecessary.",
          ],
        },
      ],
      quiz: {
        q: "Someone sends you a photo downloaded from Instagram and it has zero EXIF metadata. What does that prove?",
        opts: [
          { text: "It proves someone intentionally forged it to hide AI.", correct: false },
          { text: "Nothing conclusive — major social platforms routinely strip EXIF metadata on upload.", correct: true },
          { text: "It guarantees the photo was taken with a DSLR camera.", correct: false },
        ],
        feedback: "Correct — most social and messaging platforms strip EXIF automatically for bandwidth and privacy, so missing metadata is completely normal.",
      },
      sources: [
        "MinervaAI Forensics Lab — /api/v1/forensics/inspect & /scrub (100% in-memory)",
        "FTC Consumer Sentinel Network Data Book 2024 (ftc.gov)",
      ],
    },
    {
      id: "impersonation",
      num: "03",
      tag: "SCAM DEFENSE",
      readTime: "6 MIN READ",
      level: "CRITICAL",
      title: "Spotting Impersonation, Phishing & 'Digital Arrest' Scams",
      subtitle: "Learn the exact psychological pressure patterns behind the fastest-growing cyber frauds reported in 2024.",
      points: [
        "FTC 2024: Imposter scams were #1 by volume (845,000+ reports, $2.95B lost).",
        "No police, court, or regulator performs 'digital arrests' over video calls.",
        "Always break the urgency loop and verify through an official independent channel.",
      ],
      stat: {
        source: "// FBI IC3 2024 REPORT ($16.6B TOTAL)",
        value: "$2.95B",
        caption: "FTC 2024 reported losses from imposter scams alone (with government impersonation at $789M). FBI IC3 total 2024 cyber losses crossed $16.6B (+33% YoY).",
        unit: "B",
        bars: [
          { label: "INVESTMENT", value: 6.5, prefix: "$", color: "#ff2a9d" },
          { label: "FTC IMPOSTER", value: 2.95, prefix: "$", color: "#9d4edd" },
          { label: "BEC", value: 2.7, prefix: "$", color: "#00f0ff" },
          { label: "TECH SUPP.", value: 1.46, prefix: "$", color: "#00f5a0" },
        ],
      },
      sections: [
        {
          heading: "Anatomy of a modern impersonation scam",
          body: [
            "Scammers combine stolen profile photos, spoofed caller IDs, urgent legal threats, or polished AI-written messages to trigger panic before you stop to verify. In India, 'digital arrest' scams pose as police, CBI, or customs officials over WhatsApp/Skype video calls demanding money to 'clear your name'.",
            "In the US and globally, Business Email Compromise (BEC — $2.7B in FBI IC3 2024 losses), fake tech-support popups ($1.46B), and crypto investment lures ($6.5B+) follow the exact same playbook: trust hijack → urgency → irreversible payment.",
          ],
          bullets: [
            "Red flag 1: Secrecy demands ('do not tell family, friends, or your bank').",
            "Red flag 2: Urgent payment via wire transfer, crypto, gift cards, or UPI to a 'verification account'.",
            "Red flag 3: Lookalike URLs, mismatched email sender domains, or newly created social accounts.",
          ],
        },
        {
          heading: "The 30-second verification habit",
          body: [
            "Slow down the moment any message creates fear, excitement, or time pressure. Legitimate banks, employers, and law enforcement will always allow independent verification.",
          ],
          bullets: [
            "Hang up and call back using the official number from the back of your card or official .gov/.org site.",
            "For family/friend voice or video emergencies: ask a private shared question only they would know.",
            "In India, immediately dial 1930 or file at cybercrime.gov.in if funds were transferred.",
          ],
        },
      ],
      quiz: {
        q: "A video caller in a police uniform claims your bank account is linked to crime and demands an immediate 'escrow transfer' while staying on camera. What should you do?",
        opts: [
          { text: "Transfer the money to clear your record faster.", correct: false },
          { text: "Disconnect immediately — 'digital arrests' are scams. Verify via official numbers / call 1930.", correct: true },
          { text: "Send a photo of your ID card so they can verify you.", correct: false },
        ],
        feedback: "100% right — law enforcement never conducts arrests or demands 'escrow/clearance' transfers over video calls. Hang up and report on cybercrime.gov.in / 1930 (India) or ic3.gov (US).",
      },
      sources: [
        "FBI IC3 2024 Internet Crime Report — 859,532 complaints, $16.6B losses (ic3.gov)",
        "FTC Consumer Sentinel Network Data Book 2024 — $12.5B losses, 845K+ imposter reports (ftc.gov)",
        "India NCRP / 1930 Cybercrime Helpline (cybercrime.gov.in)",
      ],
    },
    {
      id: "accounts",
      num: "04",
      tag: "ACCOUNT HARDENING",
      readTime: "5 MIN READ",
      level: "ESSENTIAL",
      title: "Locking Down Your Digital Identity in 10 Minutes",
      subtitle: "High-leverage security habits that stop the majority of account takeovers, SIM swaps, and credential leaks.",
      points: [
        "Protect your primary email first — it is the master reset key for every other account.",
        "Move from SMS codes to authenticator apps or passkeys wherever supported.",
        "Keep unique passwords in a password manager and store recovery codes offline.",
      ],
      stat: {
        source: "// INDIA CERT-IN 2024 TELEMETRY",
        value: "2.04M+",
        caption: "20,41,360 cybersecurity incidents tracked by CERT-In in 2024 — the highest annual volume ever recorded in India, highlighting why layered hygiene matters.",
        unit: "M",
        bars: [
          { label: "FBI BREACH", value: 1.45, prefix: "$", color: "#00f0ff" },
          { label: "TECH SUPP.", value: 1.46, prefix: "$", color: "#9d4edd" },
          { label: "BEC", value: 2.7, prefix: "$", color: "#ff2a9d" },
        ],
      },
      sections: [
        {
          heading: "Priority order: defend the crown jewels first",
          body: [
            "You do not need enterprise software to drastically lower your personal risk. Start with the single account attackers target first: your primary email. Anyone who resets your email can reset banking, cloud photos, and social profiles within minutes.",
          ],
          bullets: [
            "1. Primary Email: turn on passkeys or TOTP authenticator 2FA (avoid SMS if possible).",
            "2. Unique Passwords: stop reusing passwords across shopping, college, work, and social sites.",
            "3. Phone / SIM: set a carrier account PIN or SIM lock to resist SIM-swap attacks.",
            "4. Cloud & Photos: review active device sessions and revoke unrecognized logins.",
          ],
        },
        {
          heading: "Track your progress privately",
          body: [
            "Use MinervaAI's Identity Vault → Identity Protection Checklist to check off all 6 areas locally inside your browser without handing your data to any cloud tracker.",
          ],
        },
      ],
      quiz: {
        q: "Which single account should you lock down with strong 2FA/passkeys FIRST?",
        opts: [
          { text: "A food-delivery app you rarely use.", correct: false },
          { text: "Your primary email account, since it controls password resets for other services.", correct: true },
          { text: "A public gaming leaderboard profile.", correct: false },
        ],
        feedback: "Spot on — securing your primary email protects the reset gateway for your entire digital identity.",
      },
      sources: [
        "CERT-In 2024 cybersecurity incident disclosures (20,41,360 incidents)",
        "MinervaAI Identity Vault — local 6-point Identity Readiness Checklist",
      ],
    },
    {
      id: "deepfakes",
      num: "05",
      tag: "DEEPFAKES & VOICE",
      readTime: "5 MIN READ",
      level: "INTERMEDIATE",
      title: "Recognizing Synthetic Video, Face Swaps & Voice Clones",
      subtitle: "Understand what human eyes can catch, what AI can now mimic effortlessly, and why safe word verification wins.",
      points: [
        "Old tells (bad hands, blinking glitches) are disappearing rapidly in newer generators.",
        "Voice cloning needs only a short public audio clip to mimic cadence and tone.",
        "Never rely on 'eyeballing' alone — verify identity via a second independent channel.",
      ],
      stat: {
        source: "// FTC 2024 LOSS BREAKDOWN",
        value: "$789M",
        caption: "Losses from government impersonation scams alone in FTC 2024 data (up $171M from 2023), reflecting increasingly convincing impersonation attacks.",
        unit: "M",
        bars: [
          { label: "GOV IMPOSTER", value: 789, prefix: "$", color: "#ff2a9d" },
          { label: "INCREASE YOY", value: 171, prefix: "+$", color: "#00f0ff" },
        ],
      },
      sections: [
        {
          heading: "Why 'visual spotting' is no longer enough",
          body: [
            "Two years ago, extra fingers, garbled text, and awkward lip-sync were reliable giveaways. Today's top models produce photorealistic lighting, natural speech pauses, and convincing face reenactment.",
            "Remember MinervaAI's boundary: an image-only detector cannot verify video deepfakes, face swaps, or voice clones. Those require separate specialized models AND human verification protocols.",
          ],
          bullets: [
            "Watch for context anomalies: does the message match how this person actually communicates?",
            "Listen for urgent emotional hooks paired with payment, password, or OTP requests.",
            "Establish a family/team 'safe word' or callback rule for urgent financial or emergency requests.",
          ],
        },
      ],
      quiz: {
        q: "Your colleague sends a convincing voice note asking you to immediately pay a vendor invoice to a new bank account. What is the safest response?",
        opts: [
          { text: "Pay immediately because the voice sounds exactly like them.", correct: false },
          { text: "Call or meet them on a known verified channel before approving any payment change.", correct: true },
          { text: "Reply to the same chat asking 'Are you really you?'", correct: false },
        ],
        feedback: "Exactly — always confirm payment or credential changes out-of-band using a known trusted contact method.",
      },
      sources: [
        "FTC Consumer Sentinel Network Data Book 2024 (government impersonation stats)",
        "MinervaAI Product Blueprint §4.5 — Face manipulation & video boundaries",
      ],
    },
    {
      id: "recovery",
      num: "06",
      tag: "EVIDENCE & RECOVERY",
      readTime: "4 MIN READ",
      level: "ACTION GUIDE",
      title: "The First 60 Minutes After Suspected Identity Misuse",
      subtitle: "A calm, ordered response checklist to preserve proof, contain damage, and file stronger reports.",
      points: [
        "Minute 0–15: Preserve originals, URLs, timestamps, and SHA-256 hashes before confronting anyone.",
        "Minute 15–30: Lock down affected accounts, revoke sessions, and notify banks if money is at risk.",
        "Minute 30–60: Submit structured platform takedowns and official cybercrime portal reports.",
      ],
      stat: {
        source: "// MINERVAAI RESPONSE WORKFLOW",
        value: "4 STEPS",
        caption: "Calm, evidence-first escalation consistently leads to faster platform takedowns and better outcomes when contacting banks or law enforcement.",
        unit: "m",
        bars: [
          { label: "PRESERVE", value: 15, color: "#00f0ff" },
          { label: "CONTAIN", value: 30, color: "#9d4edd" },
          { label: "REPORT", value: 45, color: "#ffb703" },
          { label: "ESCALATE", value: 60, color: "#ff2a9d" },
        ],
      },
      sections: [
        {
          heading: "Step-by-step first-hour playbook",
          body: [
            "When you discover a fake profile, altered image, or leaked photo, panic leads to deleting or overwriting the very proof platforms and police need. Follow these four calm stages instead:",
          ],
          bullets: [
            "0–15 min (Preserve): Save original files untouched, copy exact URLs & handles, hash files in Forensics Lab, and log everything inside Identity Vault.",
            "15–30 min (Contain): Change passwords on affected accounts, rotate 2FA, alert your bank immediately (or call 1930 in India if money moved).",
            "30–45 min (Report): Use Identity Vault's Takedown Draft Generator to file crisp impersonation/media reports with official platforms.",
            "45–60 min (Support): For intimate imagery, use hash-based removal tools (StopNCII.org / Take It Down). For severe harm, consult licensed legal counsel.",
          ],
        },
      ],
      quiz: {
        q: "Before sending a takedown report for a fake profile using your photo, what should you do FIRST?",
        opts: [
          { text: "Publicly argue with the impersonator in the comments.", correct: false },
          { text: "Preserve exact URLs, untouched screenshots, timestamps, and a SHA-256 hash of key files.", correct: true },
          { text: "Delete your own real account immediately.", correct: false },
        ],
        feedback: "Right — preserving clean, timestamped evidence before alerting the impersonator prevents them from wiping proof before reviewers inspect it.",
      },
      sources: [
        "MinervaAI Legal Playbook & Official Portals (cybercrime.gov.in, ic3.gov, stopncii.org)",
        "MinervaAI Forensics Lab — SHA-256 Evidence Integrity & Privacy Scrubber",
      ],
    },
  ];

  let activeLessonId = null;

  const LESSON_PORTRAITS = {
    "ai-detection": "/static/assets/hero-identity.jpg",
    "metadata": "/static/assets/closing-profile.jpg",
    "impersonation": "/static/assets/closing-refract.jpg",
    "hardening": "/static/assets/hero-identity.jpg",
    "deepfake-basics": "/static/assets/closing-profile.jpg",
    "recovery": "/static/assets/closing-refract.jpg",
  };

  const _lrPlayer = {
    timer: null,
    scenes: [],
    idx: 0,
    playing: false,
    voiceOn: false,
    bound: false,
  };

  function _clearLrTimer() {
    if (_lrPlayer.timer) {
      clearTimeout(_lrPlayer.timer);
      _lrPlayer.timer = null;
    }
  }

  function _cancelLrSpeech() {
    try {
      if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    } catch {}
  }

  function _updateLrPlayerUI(badgeText) {
    const player = $("lr-player");
    const badge = $("lr-player-badge");
    const sceneEl = $("lr-player-scene");
    const captions = $("lr-captions");
    const fill = $("lr-player-fill");
    const playBtn = $("lr-play-btn");
    const voiceBtn = $("lr-voice-btn");
    if (!player) return;

    const total = Math.max(1, _lrPlayer.scenes.length);
    const num = String(Math.min(_lrPlayer.idx + 1, total)).padStart(2, "0");
    const tot = String(total).padStart(2, "0");

    player.classList.toggle("playing", _lrPlayer.playing);
    if (badge) badge.textContent = badgeText || (_lrPlayer.playing ? "● PLAYING" : "● BRIEFING READY");
    if (sceneEl) sceneEl.textContent = `SCENE ${num} / ${tot}`;
    if (captions) captions.textContent = _lrPlayer.scenes[_lrPlayer.idx] || "";
    if (fill) {
      const pct = total <= 1 ? 100 : ((_lrPlayer.idx + (_lrPlayer.playing ? 1 : 0)) / total) * 100;
      fill.style.width = `${Math.min(100, Math.max(0, pct))}%`;
    }
    if (playBtn) playBtn.textContent = _lrPlayer.playing ? "❚❚ Pause Briefing" : "▶ Play Briefing";
    if (voiceBtn) voiceBtn.textContent = _lrPlayer.voiceOn ? "Voice: ON" : "Voice: OFF";
  }

  function stopLessonPlayer(resetIdx = false) {
    _lrPlayer.playing = false;
    _clearLrTimer();
    _cancelLrSpeech();
    if (resetIdx) _lrPlayer.idx = 0;
    _updateLrPlayerUI(resetIdx ? "● BRIEFING READY" : "● PAUSED");
  }

  function _advanceLrScene() {
    if (!_lrPlayer.playing) return;
    _clearLrTimer();
    _cancelLrSpeech();

    const text = _lrPlayer.scenes[_lrPlayer.idx];
    if (!text) {
      _lrPlayer.playing = false;
      _updateLrPlayerUI("● COMPLETE");
      const fill = $("lr-player-fill");
      if (fill) fill.style.width = "100%";
      return;
    }

    _updateLrPlayerUI("● PLAYING");

    const goNext = () => {
      if (!_lrPlayer.playing) return;
      if (_lrPlayer.idx < _lrPlayer.scenes.length - 1) {
        _lrPlayer.idx += 1;
        _advanceLrScene();
      } else {
        _lrPlayer.playing = false;
        _updateLrPlayerUI("● COMPLETE");
        const fill = $("lr-player-fill");
        if (fill) fill.style.width = "100%";
      }
    };

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const baseMs = Math.max(3800, Math.min(7200, text.length * 48));

    if (_lrPlayer.voiceOn && "speechSynthesis" in window) {
      try {
        const utter = new SpeechSynthesisUtterance(text);
        utter.rate = 0.98;
        utter.pitch = 1.0;
        let finished = false;
        const doneOnce = () => {
          if (finished) return;
          finished = true;
          _lrPlayer.timer = setTimeout(goNext, 450);
        };
        utter.onend = doneOnce;
        utter.onerror = doneOnce;
        window.speechSynthesis.speak(utter);
        // Safety fallback in case browser speech engine stalls
        _lrPlayer.timer = setTimeout(doneOnce, Math.max(12000, baseMs * 2.2));
        return;
      } catch {}
    }

    _lrPlayer.timer = setTimeout(goNext, reduced ? 4200 : baseMs);
  }

  const LESSON_VIDEOS = {
    detectors: "ai-detection.mp4",
    metadata: "metadata.mp4",
    impersonation: "impersonation.mp4",
    accounts: "hardening.mp4",
    deepfakes: "deepfake-basics.mp4",
    recovery: "recovery.mp4",
  };

  const LESSON_TRANSCRIPTS = {
    detectors:
      "Welcome to MinervaAI Academy. Today we are looking at how AI image detectors actually work, and why you should never treat a score as proof. Detectors like Smaug compare visual texture and lighting patterns against training data. A score of 0.92 does not mean an image is legally proven fake. Heavy social media compression, beauty filters, and screenshots can all cause false alarms. Always pair an automated score with source checks, metadata inspection, and human judgment.",
    metadata:
      "Every raw photo from your phone can carry hidden EXIF metadata, including your device model, exact timestamp, and sometimes GPS coordinates. Before sharing personal photos publicly, run them through MinervaAI Forensics Lab scrubber to strip hidden tags. On the other hand, if you receive a suspicious file as evidence, never scrub it first. Record its SHA-256 fingerprint to prove the original stayed untouched.",
    impersonation:
      "Modern impersonation scams often rely on fear and urgency. In 2024 alone, imposter scams caused nearly three billion dollars in reported FTC losses. Remember this simple rule: real banks, police, and government agencies will never conduct a digital arrest over video call, demand secrecy, or ask for clearance transfers. Always hang up and call back using an official verified number.",
    accounts:
      "You can dramatically lower your risk of account takeover in ten minutes. Start with strong unique passwords stored in a password manager. Switch from SMS codes to an authenticator app or passkey for two-factor authentication. Turn on SIM-swap protection with your mobile carrier, and save your offline recovery keys somewhere safe.",
    deepfakes:
      "Just a few seconds of public video can now be used to clone someone's voice. Because visual flaws are getting harder to spot, focus on context instead of pixels. Agree on a private family or team safe word for emergency or money requests, and always verify urgent invoice or bank changes over a second independent channel.",
    recovery:
      "If you discover a fake profile or altered image using your identity, stay calm and follow this order. First fifteen minutes: preserve untouched screenshots, exact URLs, and SHA-256 hashes before confronting anyone. Next fifteen: lock down passwords, rotate two-factor authentication, and alert your bank if money is at risk. Final thirty: file platform takedowns using Identity Vault and report at cybercrime.gov.in, 1930, ic3.gov, or stopncii.org.",
  };

  function initLessonPlayer(lesson) {
    stopLessonPlayer(true);

    const file = LESSON_VIDEOS[lesson.id] || `${lesson.id}.mp4`;
    const baseName = file.replace(/\.mp4$/i, "");

    // Wire full transcript card + copy button
    const txEl = $("lr-transcript-text");
    if (txEl) txEl.textContent = LESSON_TRANSCRIPTS[lesson.id] || `${lesson.title}. ${lesson.subtitle}`;
    const copyBtn = $("lr-copy-transcript");
    if (copyBtn) {
      copyBtn.onclick = async () => {
        try {
          await navigator.clipboard.writeText(txEl?.textContent || "");
          showToast("Copied lesson transcript");
        } catch {
          showToast("Copy failed");
        }
      };
    }

    // Show real SadTalker lip-synced MP4 video immediately with WebVTT captions (fallback to stage only on error)
    const vid = $("lr-video");
    const track = $("lr-video-track");
    const stage = $("lr-player-stage");
    const controls = $("lr-player-controls");
    if (vid && stage && controls) {
      const vidUrl = `/static/assets/videos/${file}?v=3`;
      if (track) track.src = `/static/assets/videos/${baseName}.vtt?v=1`;
      vid.pause();
      vid.onerror = () => {
        if (activeLessonId !== lesson.id) return;
        vid.hidden = true;
        stage.hidden = false;
        controls.hidden = false;
      };
      vid.src = vidUrl;
      vid.load();
      vid.hidden = false;
      stage.hidden = true;
      controls.hidden = true;
    }

    const img = $("lr-player-img");
    if (img) {
      img.src = LESSON_PORTRAITS[lesson.id] || "/static/assets/hero-identity.jpg";
      img.alt = `${lesson.title} — presenter portrait`;
    }

    _lrPlayer.scenes = [
      `${lesson.title}. ${lesson.subtitle}`,
      ...(lesson.points || []),
      lesson.stat && lesson.stat.caption ? `Key metric (${lesson.stat.value}): ${lesson.stat.caption}` : "",
    ].filter(Boolean);
    _lrPlayer.idx = 0;

    if (!_lrPlayer.bound) {
      _lrPlayer.bound = true;
      const playBtn = $("lr-play-btn");
      const restartBtn = $("lr-restart-btn");
      const voiceBtn = $("lr-voice-btn");

      if (playBtn) {
        playBtn.addEventListener("click", () => {
          if (_lrPlayer.playing) {
            stopLessonPlayer(false);
          } else {
            if (_lrPlayer.idx >= _lrPlayer.scenes.length - 1 && $("lr-player-badge")?.textContent.includes("COMPLETE")) {
              _lrPlayer.idx = 0;
            }
            _lrPlayer.playing = true;
            _advanceLrScene();
          }
        });
      }

      if (restartBtn) {
        restartBtn.addEventListener("click", () => {
          _clearLrTimer();
          _cancelLrSpeech();
          _lrPlayer.idx = 0;
          _lrPlayer.playing = true;
          _advanceLrScene();
        });
      }

      if (voiceBtn) {
        voiceBtn.addEventListener("click", () => {
          if (!("speechSynthesis" in window)) {
            showToast("Browser speech synthesis is unavailable on this device");
            return;
          }
          _lrPlayer.voiceOn = !_lrPlayer.voiceOn;
          if (!_lrPlayer.voiceOn) _cancelLrSpeech();
          _updateLrPlayerUI(_lrPlayer.playing ? "● PLAYING" : undefined);
          if (_lrPlayer.playing) _advanceLrScene();
          showToast(_lrPlayer.voiceOn ? "Voice narration enabled" : "Voice narration muted");
        });
      }
    }

    _updateLrPlayerUI("● BRIEFING READY");
  }

  function _getLessonsDoneSet() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_LESSONS) || "[]");
      return new Set(Array.isArray(raw) ? raw : []);
    } catch {
      return new Set();
    }
  }

  function _saveLessonsDoneSet(set) {
    try { localStorage.setItem(STORAGE_LESSONS, JSON.stringify([...set])); } catch {}
  }

  function openLesson(id) {
    const idx = ACADEMY_LESSONS.findIndex((x) => x.id === id);
    if (idx === -1) return;
    const lesson = ACADEMY_LESSONS[idx];
    activeLessonId = lesson.id;

    const doneSet = _getLessonsDoneSet();
    const isDone = doneSet.has(lesson.id);

    $("lr-eyebrow").textContent = `// ${lesson.num} · ${lesson.tag}`;
    $("lesson-reader-title").textContent = lesson.title;
    $("lesson-reader-title").dataset.orig = lesson.title;
    $("lr-subtitle").textContent = lesson.subtitle;
    $("lr-readtime").textContent = lesson.readTime;
    $("lr-level").textContent = lesson.level;

    const syncDoneUi = (done) => {
      $("lr-status-pill").textContent = done ? "● COMPLETED" : "INCOMPLETE";
      $("lr-status-pill").className = done ? "ready-pill" : "hud-sublabel";
      $("lr-toggle-done").textContent = done ? "Completed — Toggle" : "Mark Complete";
    };
    syncDoneUi(isDone);

    $("lr-toggle-done").onclick = () => {
      const s = _getLessonsDoneSet();
      const nowDone = !s.has(lesson.id);
      if (nowDone) s.add(lesson.id);
      else s.delete(lesson.id);
      _saveLessonsDoneSet(s);
      syncDoneUi(nowDone);
      renderAcademyLessons();
      showToast(nowDone ? `Lesson ${lesson.num} completed` : "Lesson unchecked");
    };

    // Stat banner
    $("lr-stat-source").textContent = lesson.stat.source;
    $("lr-stat-value").textContent = lesson.stat.value;
    $("lr-stat-caption").textContent = lesson.stat.caption;

    // Detailed sections (safe DOM creation)
    const secWrap = $("lr-sections");
    secWrap.innerHTML = "";
    lesson.sections.forEach((sec) => {
      const card = document.createElement("article");
      card.className = "cyber-panel lr-sec-card spotlight";
      const h2 = document.createElement("h2");
      h2.textContent = sec.heading;
      card.appendChild(h2);
      (sec.body || []).forEach((para) => {
        const p = document.createElement("p");
        p.textContent = para;
        card.appendChild(p);
      });
      if (sec.bullets && sec.bullets.length) {
        const ul = document.createElement("ul");
        sec.bullets.forEach((b) => {
          const li = document.createElement("li");
          li.textContent = b;
          ul.appendChild(li);
        });
        card.appendChild(ul);
      }
      secWrap.appendChild(card);
    });

    // Interactive quiz
    const qOpts = $("lr-quiz-opts");
    const qFb = $("lr-quiz-feedback");
    $("lr-quiz-q").textContent = lesson.quiz.q;
    qOpts.innerHTML = "";
    qFb.hidden = true;
    lesson.quiz.opts.forEach((opt) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "quiz-opt";
      btn.textContent = opt.text;
      btn.addEventListener("click", () => {
        qOpts.querySelectorAll(".quiz-opt").forEach((b) => {
          b.disabled = true;
          b.classList.remove("correct", "wrong");
        });
        btn.classList.add(opt.correct ? "correct" : "wrong");
        qFb.textContent = (opt.correct ? "Correct! " : "Not quite. ") + lesson.quiz.feedback;
        qFb.hidden = false;
      });
      qOpts.appendChild(btn);
    });

    // Sources
    const srcUl = $("lr-sources");
    srcUl.innerHTML = "";
    lesson.sources.forEach((src) => {
      const li = document.createElement("li");
      li.textContent = src;
      srcUl.appendChild(li);
    });

    // Prev / Next buttons
    const prevBtn = $("lr-prev-btn");
    const nextBtn = $("lr-next-btn");
    prevBtn.disabled = idx === 0;
    prevBtn.onclick = () => { if (idx > 0) openLesson(ACADEMY_LESSONS[idx - 1].id); };
    nextBtn.disabled = idx === ACADEMY_LESSONS.length - 1;
    nextBtn.onclick = () => { if (idx < ACADEMY_LESSONS.length - 1) openLesson(ACADEMY_LESSONS[idx + 1].id); };
    $("lr-back").onclick = () => {
      stopLessonPlayer(true);
      showView("academy");
    };

    initLessonPlayer(lesson);
    showView("lesson");
    requestAnimationFrame(() => drawBarChart("lr-chart", lesson.stat.bars, lesson.stat.unit || ""));
  }

  function renderAcademyLessons() {
    const grid = $("academy-lessons");
    const prog = $("academy-progress");
    if (!grid) return;
    const doneSet = _getLessonsDoneSet();
    grid.innerHTML = "";

    ACADEMY_LESSONS.forEach((l) => {
      const isDone = doneSet.has(l.id);
      const card = document.createElement("article");
      card.className = "cyber-panel lesson-card lesson-card-clickable spotlight" + (isDone ? " completed" : "");
      card.addEventListener("click", (e) => {
        if (e.target.closest("button")) return;
        openLesson(l.id);
      });

      const top = document.createElement("div");
      top.className = "lesson-top mono";
      const num = document.createElement("span");
      num.className = "neon-cyan";
      num.textContent = `${l.num} // ${l.tag} · ${l.readTime}`;
      const badge = document.createElement("span");
      badge.className = isDone ? "ready-pill" : "hud-sublabel";
      badge.textContent = isDone ? "● COMPLETED" : "TAP TO READ";
      top.append(num, badge);

      const h3 = document.createElement("h3");
      h3.textContent = l.title;

      const ul = document.createElement("ul");
      ul.className = "lesson-points";
      l.points.forEach((pt) => {
        const li = document.createElement("li");
        li.textContent = pt;
        ul.appendChild(li);
      });

      const actions = document.createElement("div");
      actions.className = "lesson-card-actions";

      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "btn btn-primary btn-glow";
      openBtn.textContent = "Open Full Module →";
      openBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        openLesson(l.id);
      });

      const doneBtn = document.createElement("button");
      doneBtn.type = "button";
      doneBtn.className = "btn btn-secondary";
      doneBtn.textContent = isDone ? "Completed ✓" : "Mark Complete";
      doneBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const s = _getLessonsDoneSet();
        if (s.has(l.id)) s.delete(l.id);
        else s.add(l.id);
        _saveLessonsDoneSet(s);
        renderAcademyLessons();
        showToast(isDone ? "Lesson unchecked" : `Lesson ${l.num} completed`);
      });

      actions.append(openBtn, doneBtn);
      card.append(top, h3, ul, actions);
      grid.appendChild(card);
    });

    if (prog) prog.textContent = `${doneSet.size}/${ACADEMY_LESSONS.length}`;
  }

  function drawBarChart(canvasId, items, unitSuffix = "") {
    const canvas = $(canvasId);
    if (!canvas || !items || !items.length) return;
    const ctx = canvas.getContext("2d");
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(300, rect.width || 500);
    const h = 212;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const isLight = document.documentElement.getAttribute("data-theme") === "light";
    ctx.clearRect(0, 0, w, h);

    // Subtle ambient cyber-void radial backdrop
    if (!isLight) {
      const bgGrad = ctx.createRadialGradient(w * 0.5, h * 0.42, 12, w * 0.5, h * 0.5, w * 0.65);
      bgGrad.addColorStop(0, "rgba(0, 240, 255, 0.08)");
      bgGrad.addColorStop(0.55, "rgba(157, 78, 221, 0.05)");
      bgGrad.addColorStop(1, "rgba(3, 2, 8, 0.15)");
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, w, h);
    }

    const maxVal = Math.max(1e-6, ...items.map((x) => Math.max(0, Number(x.value) || 0)));
    const padX = 28;
    const padTop = 34;
    const padBot = 38;
    const ch = h - padTop - padBot;
    const slotW = (w - padX * 2) / items.length;

    // Dotted telemetry horizontal grid + subtle side ticks
    ctx.save();
    for (let g = 0; g <= 4; g++) {
      const gy = padTop + (ch * g) / 4;
      ctx.strokeStyle = isLight
        ? (g === 4 ? "rgba(20,22,24,0.28)" : "rgba(20,22,24,0.08)")
        : (g === 4 ? "rgba(0,240,255,0.42)" : "rgba(0,240,255,0.11)");
      ctx.lineWidth = g === 4 ? 1.2 : 1;
      ctx.setLineDash(g === 4 ? [] : [3, 5]);
      ctx.beginPath();
      ctx.moveTo(padX, gy);
      ctx.lineTo(w - padX, gy);
      ctx.stroke();

      // Tiny axis tick marks
      ctx.setLineDash([]);
      ctx.fillStyle = isLight ? "rgba(20,22,24,0.35)" : "rgba(0,240,255,0.48)";
      ctx.fillRect(padX - 6, gy - 0.5, 4, 1);
      ctx.fillRect(w - padX + 2, gy - 0.5, 4, 1);
    }
    ctx.restore();

    const hexToRgba = (hex, alpha) => {
      const clean = (hex || "#00f0ff").replace("#", "");
      if (clean.length !== 6) return `rgba(0,240,255,${alpha})`;
      const r = parseInt(clean.slice(0, 2), 16);
      const g = parseInt(clean.slice(2, 4), 16);
      const b = parseInt(clean.slice(4, 6), 16);
      return `rgba(${r},${g},${b},${alpha})`;
    };

    const peaks = [];

    items.forEach((it, idx) => {
      const val = Math.max(0, Number(it.value) || 0);
      const bx = padX + idx * slotW + slotW * 0.18;
      const bw = Math.min(84, slotW * 0.64);
      const cx = padX + idx * slotW + slotW * 0.5;
      const bxCentered = cx - bw / 2;
      const bh = Math.max(val > 0 ? 6 : 2, (val / maxVal) * ch);
      const by = padTop + ch - bh;
      peaks.push({ x: cx, y: by, color: it.color });

      // Translucent background capacity track
      ctx.fillStyle = isLight ? "rgba(20,22,24,0.05)" : "rgba(255,255,255,0.035)";
      ctx.fillRect(bxCentered, padTop, bw, ch);
      ctx.strokeStyle = isLight ? "rgba(20,22,24,0.09)" : "rgba(255,255,255,0.07)";
      ctx.lineWidth = 1;
      ctx.strokeRect(bxCentered, padTop, bw, ch);

      // Luminous vertical gradient column
      const grad = ctx.createLinearGradient(0, by, 0, padTop + ch);
      grad.addColorStop(0, hexToRgba(it.color, 0.96));
      grad.addColorStop(0.55, hexToRgba(it.color, 0.52));
      grad.addColorStop(1, hexToRgba(it.color, 0.12));

      ctx.save();
      if (!isLight) {
        ctx.shadowColor = it.color;
        ctx.shadowBlur = 16;
      }
      ctx.fillStyle = grad;
      ctx.fillRect(bxCentered, by, bw, bh);
      ctx.restore();

      // Segmented LED micro-notches inside bar
      ctx.fillStyle = isLight ? "rgba(255,255,255,0.45)" : "rgba(3,2,8,0.42)";
      for (let sy = by + 6; sy < padTop + ch - 3; sy += 6) {
        ctx.fillRect(bxCentered, sy, bw, 1.5);
      }

      // Crisp inner side glow borders
      ctx.strokeStyle = hexToRgba(it.color, 0.65);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(bxCentered + 0.5, padTop + ch);
      ctx.lineTo(bxCentered + 0.5, by);
      ctx.lineTo(bxCentered + bw - 0.5, by);
      ctx.lineTo(bxCentered + bw - 0.5, padTop + ch);
      ctx.stroke();

      // Bright laser top cap
      ctx.save();
      if (!isLight) {
        ctx.shadowColor = "#ffffff";
        ctx.shadowBlur = 10;
      }
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(bxCentered - 2, by - 1.5, bw + 4, 2.5);
      ctx.restore();

      // Subtle floating HUD value pill above bar
      const valText = `${it.prefix || ""}${it.value}${unitSuffix}`;
      ctx.font = "700 10px 'JetBrains Mono', ui-monospace, monospace";
      const tw = ctx.measureText(valText).width;
      const pw = tw + 12;
      const ph = 16;
      const px = cx - pw / 2;
      const py = Math.max(4, by - 25);

      ctx.fillStyle = isLight ? "rgba(255,255,255,0.9)" : "rgba(8,10,20,0.88)";
      ctx.strokeStyle = hexToRgba(it.color, 0.78);
      ctx.lineWidth = 1;
      ctx.fillRect(px, py, pw, ph);
      ctx.strokeRect(px, py, pw, ph);

      ctx.textAlign = "center";
      ctx.fillStyle = isLight ? "#141618" : "#f8fafc";
      ctx.fillText(valText, cx, py + 11.5);

      // X-axis label
      ctx.font = "600 9px 'JetBrains Mono', ui-monospace, monospace";
      ctx.fillStyle = isLight ? "#4b5259" : "#94a3b8";
      ctx.fillText(it.label, cx, h - 14);
    });

    // Glowing holographic trend spline connecting peaks
    if (peaks.length >= 2) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(peaks[0].x, peaks[0].y);
      for (let i = 1; i < peaks.length; i++) {
        const prev = peaks[i - 1];
        const cur = peaks[i];
        const mx = (prev.x + cur.x) / 2;
        ctx.bezierCurveTo(mx, prev.y, mx, cur.y, cur.x, cur.y);
      }
      ctx.strokeStyle = isLight ? "rgba(20,22,24,0.35)" : "rgba(255,255,255,0.52)";
      ctx.lineWidth = 1.4;
      if (!isLight) {
        ctx.shadowColor = "#00f0ff";
        ctx.shadowBlur = 10;
      }
      ctx.stroke();

      // Diamond peak nodes
      peaks.forEach((p) => {
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y - 4);
        ctx.lineTo(p.x + 4, p.y);
        ctx.lineTo(p.x, p.y + 4);
        ctx.lineTo(p.x - 4, p.y);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(p.x - 1, p.y - 1, 2, 2);
      });
      ctx.restore();
    }

    ctx.textAlign = "left";
  }

  function drawAcademyCharts() {
    drawBarChart("chart-fbi-2024", [
      { label: "INVESTMENT", value: 6.5, prefix: "$", color: "#ff2a9d" },
      { label: "BEC", value: 2.7, prefix: "$", color: "#9d4edd" },
      { label: "TECH SUPP.", value: 1.46, prefix: "$", color: "#00f0ff" },
      { label: "DATA BREACH", value: 1.45, prefix: "$", color: "#00f5a0" },
    ], "B");

    drawBarChart("chart-ftc-2024", [
      { label: "2023 LOSS %", value: 27, color: "#00f0ff" },
      { label: "2024 LOSS %", value: 38, color: "#ff2a9d" },
    ], "%");
  }

  document.querySelectorAll("[data-goto-inline]").forEach((btn) => {
    btn.addEventListener("click", () => showView(btn.dataset.gotoInline));
  });

  // Init
  state.reports = loadJsonStorage(STORAGE_REPORTS, []);
  state.incidents = loadJsonStorage(STORAGE_INCIDENTS, []);
  updateCounters();
  try {
    const savedTheme = localStorage.getItem("minervaai-theme");
    if (savedTheme === "light" || savedTheme === "dark") applyTheme(savedTheme);
  } catch {}
  const ctaScramble = document.querySelector("#cta-start-detect .scramble-target");
  if (ctaScramble) {
    const orig = ctaScramble.textContent;
    $("cta-start-detect").addEventListener("pointerenter", () => scrambleText(ctaScramble, orig, 260));
  }
  initBg3DGrid();
  initCursorAura();
  initScrollProgress();
  initHudClock();
  initCardTilt();
  initHackerTelemetry();
  initAdvancedMotion();
  initTrustCanvas();
  init3DArtifacts();
  /* ==================== Financial Safety Centre ==================== */
  const FIN_SAMPLES = {
    bank: {
      context: "bank",
      sender: "+1-555-0199",
      text: "Your bank account requires immediate verification. Contact our support team to avoid account restrictions.",
    },
    payment: {
      context: "payment",
      sender: "refund-desk@gmail.com",
      text: "Urgent: approve this UPI collect request or pay a small refundable deposit within 30 minutes to claim your cashback refund: http://secure-bank-kyc.xyz/refund",
    },
    job: {
      context: "job_offer",
      sender: "hr-recruiter-fast@gmail.com",
      text: "Work from home part-time! Earn $500 daily payout with no experience required. Simple tasks: like and subscribe to videos. Contact our manager on WhatsApp only.",
    },
    urgent_benign: {
      context: "general",
      sender: "",
      text: "Please reply ASAP so we can confirm tomorrow's lunch meeting.",
    },
  };

  function initFinancialCentre() {
    const view = $("view-financial");
    if (!view) return;
    let lastResult = null;

    const tabs = view.querySelectorAll("[data-fin-tab]");
    const panels = {
      message: $("fin-panel-message"),
      url: $("fin-panel-url"),
      tx: $("fin-panel-tx"),
      voice: $("fin-panel-voice"),
      patterns: $("fin-panel-patterns"),
      headers: $("fin-panel-headers"),
      qr: $("fin-panel-qr"),
    };

    tabs.forEach((tab) => {
      tab.addEventListener("click", () => {
        const target = tab.dataset.finTab;
        tabs.forEach((t) => {
          const active = t === tab;
          t.classList.toggle("active", active);
          t.setAttribute("aria-selected", String(active));
        });
        Object.entries(panels).forEach(([k, el]) => {
          if (el) el.hidden = k !== target;
        });
        if (target !== "message" && target !== "url") {
          $("fin-results").hidden = true;
        }
      });
    });

    view.querySelectorAll("[data-fin-sample]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const s = FIN_SAMPLES[btn.dataset.finSample];
        if (!s) return;
        $("fin-msg-context").value = s.context;
        $("fin-msg-sender").value = s.sender;
        $("fin-msg-text").value = s.text;
        $("fin-msg-error").hidden = true;
        showToast("Loaded illustrative sample");
      });
    });

    view.querySelectorAll("[data-fin-url-sample]").forEach((btn) => {
      btn.addEventListener("click", () => {
        $("fin-url-input").value = btn.dataset.finUrlSample || "";
        $("fin-url-error").hidden = true;
        showToast("Loaded sample URL (not visited)");
      });
    });

    $("fin-clear-msg-btn")?.addEventListener("click", () => {
      $("fin-msg-sender").value = "";
      $("fin-msg-text").value = "";
      $("fin-msg-error").hidden = true;
      $("fin-results").hidden = true;
      lastResult = null;
    });

    function renderFinancialResult(data) {
      lastResult = data;
      const box = $("fin-results");
      box.hidden = false;

      const isUrl = data.mode === "url_static_inspection";
      $("fin-res-eyebrow").textContent = isUrl
        ? "// STATIC URL ASSESSMENT · ZERO NETWORK"
        : "// MESSAGE HEURISTIC ASSESSMENT · IN-MEMORY";
      $("fin-res-label").textContent = data.assessment_label || "Assessment complete";
      $("fin-res-meta").textContent = isUrl
        ? `Host: ${data.parsed_host} · Scheme: ${data.scheme} · ${data.score_label}`
        : `Context: ${data.context} · Sender: ${data.claimed_sender} · ${data.score_label}`;

      const score = Number(data.score) || 0;
      $("fin-res-score").textContent = String(score);
      const fill = $("fin-res-fill");
      if (fill) {
        fill.style.width = `${Math.min(100, Math.max(0, score))}%`;
        fill.style.background = score >= 55
          ? "linear-gradient(90deg, #ffb703, #ff2a9d)"
          : score >= 25
            ? "linear-gradient(90deg, #00f0ff, #ffb703)"
            : "linear-gradient(90deg, #00f5a0, #00f0ff)";
      }

      // Indicators list
      const indWrap = $("fin-indicators");
      indWrap.innerHTML = "";
      if (!data.indicators || data.indicators.length === 0) {
        const empty = document.createElement("p");
        empty.className = "muted";
        empty.textContent = "No common heuristic risk patterns matched this input. Remember: absence of flagged patterns does not guarantee safety.";
        indWrap.appendChild(empty);
      } else {
        data.indicators.forEach((ind) => {
          const card = document.createElement("div");
          card.className = `fin-ind-card sev-${ind.severity || "low"}`;
          const top = document.createElement("div");
          top.className = "fin-ind-top";
          const title = document.createElement("strong");
          title.textContent = ind.signal;
          const sev = document.createElement("span");
          sev.className = "fin-ind-sev";
          sev.textContent = `${ind.category} · ${ind.severity}`;
          top.append(title, sev);
          const p = document.createElement("p");
          p.textContent = ind.explanation;
          card.append(top, p);
          indWrap.appendChild(card);
        });
      }

      // Embedded URLs (for message mode)
      const urlsWrap = $("fin-urls-wrap");
      const urlsList = $("fin-urls-list");
      urlsList.innerHTML = "";
      if (data.extracted_urls && data.extracted_urls.length) {
        urlsWrap.hidden = false;
        data.extracted_urls.forEach((u) => {
          const li = document.createElement("li");
          li.textContent = `${u.parsed_host} — signal ${u.score}/100 (${u.assessment_label})`;
          urlsList.appendChild(li);
        });
      } else {
        urlsWrap.hidden = true;
      }

      // Recommendations & Limitations
      const recs = $("fin-recs");
      recs.innerHTML = "";
      (data.recommendations || []).forEach((r) => {
        const li = document.createElement("li");
        li.textContent = r;
        recs.appendChild(li);
      });
      const lims = $("fin-limits");
      lims.innerHTML = "";
      (data.limitations || []).forEach((l) => {
        const li = document.createElement("li");
        li.textContent = l;
        lims.appendChild(li);
      });

      // Category Signal Bar Chart
      const cs = data.category_scores || {};
      const colorMap = {
        urgency: "#ffb703",
        credentials: "#ff2a9d",
        payment: "#ff5c8a",
        impersonation: "#9d4edd",
        job_offer: "#00f0ff",
        link: "#00f5a0",
      };
      const items = Object.entries(cs).map(([k, v]) => ({
        label: k.toUpperCase().replace("_", " "),
        value: Number(v) || 0,
        color: colorMap[k] || "#00f0ff",
      }));
      requestAnimationFrame(() => drawBarChart("fin-signal-chart", items, ""));
      box.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }

    $("fin-analyze-msg-btn")?.addEventListener("click", async () => {
      const err = $("fin-msg-error");
      err.hidden = true;
      const text = $("fin-msg-text").value.trim();
      if (!text) {
        err.textContent = "Please paste a message or select one of the illustrative samples.";
        err.hidden = false;
        return;
      }
      const btn = $("fin-analyze-msg-btn");
      btn.disabled = true;
      btn.textContent = "Analyzing…";
      try {
        const res = await fetch("/api/v1/financial/analyze-message", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text,
            claimed_sender: $("fin-msg-sender").value.trim(),
            context: $("fin-msg-context").value,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error?.message || "Analysis failed");
        renderFinancialResult(data);
        showToast(`Assessment complete: ${data.assessment_label}`);
      } catch (e) {
        err.textContent = e.message || "Could not analyze message.";
        err.hidden = false;
      } finally {
        btn.disabled = false;
        btn.textContent = "Analyze Message";
      }
    });

    $("fin-analyze-url-btn")?.addEventListener("click", async () => {
      const err = $("fin-url-error");
      err.hidden = true;
      const url = $("fin-url-input").value.trim();
      if (!url) {
        err.textContent = "Please enter a URL to inspect statically.";
        err.hidden = false;
        return;
      }
      const btn = $("fin-analyze-url-btn");
      btn.disabled = true;
      btn.textContent = "Inspecting…";
      try {
        const res = await fetch("/api/v1/financial/analyze-url", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error?.message || "URL inspection failed");
        renderFinancialResult(data);
        showToast(`URL inspected statically: ${data.assessment_label}`);
      } catch (e) {
        err.textContent = e.message || "Could not inspect URL.";
        err.hidden = false;
      } finally {
        btn.disabled = false;
        btn.textContent = "Inspect URL";
      }
    });

    $("fin-log-vault-btn")?.addEventListener("click", () => {
      if (!lastResult) return;
      showView("protect");
      const title = lastResult.mode === "url_static_inspection"
        ? `Suspicious URL: ${lastResult.parsed_host}`
        : `Suspicious ${lastResult.context} message (${lastResult.assessment_label})`;
      const notes = `Financial Safety Centre | Signal Score: ${lastResult.score}/100 (${lastResult.assessment_label}) | Indicators: ${(lastResult.indicators || []).map((i) => i.signal).join("; ") || "None"}`;
      openIncidentForm({
        title,
        category: "Financial Scam / Phishing",
        status: "Open",
        notes,
      });
    });

    $("fin-copy-json-btn")?.addEventListener("click", async () => {
      if (!lastResult) return;
      try {
        await navigator.clipboard.writeText(JSON.stringify(lastResult, null, 2));
        showToast("Copied assessment JSON report");
      } catch {
        downloadJson("minervaai-financial-assessment.json", lastResult);
        showToast("Downloaded assessment JSON report");
      }
    });

    /* ---- Tab 3: Transaction Risk Awareness (Pre-Payment Check) ---- */
    const METHOD_WEIGHTS = {
      card: 5,
      bank_verified: 5,
      upi_collect: 35,
      wire: 28,
      gift_card: 40,
      crypto: 38,
    };

    function evaluateTxRisk() {
      const method = $("tx-method").value;
      let score = METHOD_WEIGHTS[method] || 10;
      const notes = [];

      if (method === "upi_collect") notes.push("UPI collect requests and QR PIN prompts send money OUT — they are never needed to receive a refund.");
      if (method === "gift_card") notes.push("No legitimate bank, utility, tax office, or employer requests payment via gift card codes.");
      if (method === "crypto") notes.push("Cryptocurrency transfers are irreversible and lack consumer chargeback protection.");
      if (method === "wire") notes.push("Wire transfers are difficult to recover once sent — verify invoice changes by voice on a known number.");

      if ($("tx-urgent").checked) { score += 18; notes.push("Urgent pressure or legal threats are common tactics to stop you from verifying calmly."); }
      if ($("tx-secret").checked) { score += 22; notes.push("Requests for secrecy strongly suggest social engineering or coercion."); }
      if ($("tx-unverified").checked) { score += 16; notes.push("Unverified request: pause and confirm directly via an official app or saved phone number."); }
      if ($("tx-changed").checked) { score += 20; notes.push("Changed bank/wallet details are the #1 indicator of Business Email Compromise (BEC)."); }
      if ($("tx-fee").checked) { score += 22; notes.push("Upfront fees to unlock a refund, job, prize, or parcel are classic advance-fee lures."); }

      score = Math.min(100, score);
      $("tx-score-badge").textContent = `${score} / 100`;
      const fill = $("tx-meter-fill");
      fill.style.width = `${score}%`;
      fill.style.background = score >= 55
        ? "linear-gradient(90deg, #ffb703, #ff2a9d)"
        : score >= 25
          ? "linear-gradient(90deg, #00f0ff, #ffb703)"
          : "linear-gradient(90deg, #00f5a0, #00f0ff)";

      $("tx-verdict").textContent = score >= 55
        ? "High risk — pause before paying"
        : score >= 25
          ? "Caution — verify independently first"
          : "Lower indicators observed";

      const ul = $("tx-notes");
      ul.innerHTML = "";
      (notes.length ? notes : ["No elevated warning flags selected. Still double-check the exact recipient name and amount before approving."]).forEach((n) => {
        const li = document.createElement("li");
        li.textContent = n;
        ul.appendChild(li);
      });
    }

    $("tx-eval-btn")?.addEventListener("click", () => {
      evaluateTxRisk();
      showToast("Evaluated pre-payment risk indicators");
    });
    $("tx-reset-btn")?.addEventListener("click", () => {
      $("tx-method").value = "card";
      ["tx-urgent", "tx-secret", "tx-unverified", "tx-changed", "tx-fee"].forEach((id) => { $(id).checked = false; });
      $("tx-score-badge").textContent = "0 / 100";
      $("tx-meter-fill").style.width = "0%";
      $("tx-verdict").textContent = "Select details to evaluate";
      $("tx-notes").innerHTML = "";
      const li = document.createElement("li");
      li.textContent = "MinervaAI does not connect to your bank or block transactions automatically. Use this as a calm 30-second pause.";
      $("tx-notes").appendChild(li);
    });

    /* ---- Tab 4: Local Voice Scam Awareness Lab (Web Audio API) ---- */
    $("voice-file-input")?.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      const err = $("voice-error");
      const statsEl = $("voice-stats");
      const canvas = $("voice-wave-canvas");
      err.hidden = true;
      if (!file) return;
      if (file.size > 25 * 1024 * 1024) {
        err.textContent = "Please choose an audio clip smaller than 25 MB for local browser decoding.";
        err.hidden = false;
        return;
      }
      statsEl.textContent = "Decoding audio locally in browser memory…";
      try {
        const buf = await file.arrayBuffer();
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        const audioCtx = new AudioCtx();
        const decoded = await audioCtx.decodeAudioData(buf);
        const ch = decoded.getChannelData(0);
        const ctx = canvas.getContext("2d");
        const w = canvas.width;
        const h = canvas.height;
        ctx.clearRect(0, 0, w, h);

        let peak = 0;
        let silenceCount = 0;
        const step = Math.max(1, Math.floor(ch.length / w));
        const mid = h / 2;

        for (let i = 0; i < ch.length; i += Math.max(1, Math.floor(ch.length / 4000))) {
          const v = Math.abs(ch[i]);
          if (v > peak) peak = v;
          if (v < 0.015) silenceCount += 1;
        }
        const sampledTotal = Math.ceil(ch.length / Math.max(1, Math.floor(ch.length / 4000)));
        const silencePct = ((silenceCount / Math.max(1, sampledTotal)) * 100).toFixed(1);

        ctx.strokeStyle = "rgba(0, 240, 255, 0.25)";
        ctx.beginPath(); ctx.moveTo(0, mid); ctx.lineTo(w, mid); ctx.stroke();

        ctx.strokeStyle = "#00f0ff";
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        for (let x = 0; x < w; x++) {
          const start = x * step;
          let maxV = 0;
          for (let j = 0; j < step && start + j < ch.length; j += Math.max(1, Math.floor(step / 12))) {
            const v = Math.abs(ch[start + j]);
            if (v > maxV) maxV = v;
          }
          const bar = maxV * (h * 0.44);
          ctx.moveTo(x, mid - bar);
          ctx.lineTo(x, mid + bar);
        }
        ctx.stroke();

        statsEl.textContent = `FILE: ${file.name} · ${decoded.duration.toFixed(1)}s · ${decoded.sampleRate} Hz · ${decoded.numberOfChannels} ch · Peak ${(peak * 100).toFixed(0)}% · Quiet frames ${silencePct}% (no ML voice-clone check performed)`;
        audioCtx.close?.();
        showToast("Decoded audio waveform locally (never uploaded)");
      } catch {
        statsEl.textContent = "Could not decode this audio format in your browser.";
        err.textContent = "Unsupported or corrupted audio file. Try MP3, WAV, M4A, or OGG.";
        err.hidden = false;
      }
    });

    $("voice-log-btn")?.addEventListener("click", () => {
      showView("protect");
      openIncidentForm({
        title: "Suspected AI voice / phone impersonation",
        category: "Financial Scam / Phishing",
        status: "Open",
        notes: "Logged from Voice Scam Awareness Lab. Record caller number, exact time, claimed identity, and whether money or credentials were requested.",
      });
    });

    $("voice-ml-btn")?.addEventListener("click", async () => {
      const err = $("voice-error");
      const out = $("voice-ml-results");
      err.hidden = true;
      const file = $("voice-file-input")?.files?.[0];
      if (!file) {
        err.textContent = "Please select an audio file (WAV, MP3, FLAC, or OGG) first.";
        err.hidden = false;
        return;
      }
      const btn = $("voice-ml-btn");
      btn.disabled = true;
      btn.textContent = "Analyzing (first run downloads model)…";
      const fd = new FormData();
      fd.append("file", file);
      try {
        const res = await fetch("/api/v1/detect/voice", { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error?.message || "Voice ML check failed");
        const pct = Math.round(Number(data.fake_score) * 100);
        $("voice-ml-label").textContent = data.prediction_label;
        $("voice-ml-score").textContent = `${pct}%`;
        $("voice-ml-meta").textContent = `Analyzed ${data.analyzed_duration_s}s of ${data.original_duration_s}s · ${data.model.inference_ms} ms (${data.model.device})`;
        const fill = $("voice-ml-fill");
        fill.style.width = `${pct}%`;
        fill.style.background = pct >= 70
          ? "linear-gradient(90deg, #ffb703, #ff2a9d)"
          : pct >= 40
            ? "linear-gradient(90deg, #00f0ff, #ffb703)"
            : "linear-gradient(90deg, #00f5a0, #00f0ff)";
        const ul = $("voice-ml-limits");
        ul.innerHTML = "";
        (data.limitations || []).forEach((l) => {
          const li = document.createElement("li");
          li.textContent = l;
          ul.appendChild(li);
        });
        out.hidden = false;
        showToast(`Voice ML check complete: ${pct}% synthetic signal`);
      } catch (e) {
        err.textContent = e.message || "Could not analyze audio clip.";
        err.hidden = false;
      } finally {
        btn.disabled = false;
        btn.textContent = "Run ML Voice Check (first 15 s)";
      }
    });

    /* ---- Tab 5: Scam Intelligence Centre ---- */
    const SCAM_INTEL = [
      {
        num: "01",
        cat: "payments",
        tag: "PAYMENTS",
        title: "Fake Payment & UPI Collect Requests",
        summary: "Attackers send unexpected collect prompts or QR codes claimed to 'receive' cashback or marketplace refunds.",
        flags: ["PIN prompt to receive money", "Urgent 'expire in 5 minutes' countdown", "Unverified marketplace buyer"],
      },
      {
        num: "02",
        cat: "impersonation",
        tag: "IMPERSONATION",
        title: "Digital Arrest & Law-Enforcement Scams",
        summary: "Callers impersonate police, customs, or cyber cells claiming parcels or IDs are tied to investigations.",
        flags: ["Video-call interrogation demands", "Strict secrecy orders ('tell nobody')", "Escrow / clearance transfers"],
      },
      {
        num: "03",
        cat: "jobs",
        tag: "JOBS & TASKS",
        title: "Task & Remote Job Advance-Fee Scams",
        summary: "High daily payouts promised for simple actions like rating hotels or liking videos before demanding 'top-up' fees.",
        flags: ["WhatsApp or Telegram-only HR", "No interview / guaranteed pay", "Upfront deposit to unlock earnings"],
      },
      {
        num: "04",
        cat: "ai",
        tag: "AI & PHISHING",
        title: "Lookalike Phishing Domains & KYC Alerts",
        summary: "Short-lived domains mimic bank or delivery brands inside subdomains or hyphenated URLs to harvest logins and OTPs.",
        flags: ["Non-HTTPS or .xyz / .top / .click TLD", "Brand name hidden in subdomain", "OTP or password entry after SMS link"],
      },
      {
        num: "05",
        cat: "ai",
        tag: "AI & VOICE",
        title: "AI Voice Clone Emergency Calls",
        summary: "Short clips from social videos can synthesize a relative's or executive's voice requesting immediate cash or wire changes.",
        flags: ["Emotional panic or secrecy", "New recipient account details", "Refuses callback on saved number"],
      },
      {
        num: "06",
        cat: "payments",
        tag: "PAYMENTS",
        title: "Investment & Fake Trading Dashboards",
        summary: "Social ads and chat groups show fabricated profits (FBI IC3 2024: $6.5B+ investment fraud losses) before blocking withdrawals.",
        flags: ["Guaranteed high returns", "Pressure to add crypto quickly", "'Tax/unlock fee' required to withdraw"],
      },
    ];

    let intelCat = "all";
    function renderScamIntel() {
      const grid = $("intel-grid");
      if (!grid) return;
      const q = ($("intel-search")?.value || "").trim().toLowerCase();
      grid.innerHTML = "";
      const list = SCAM_INTEL.filter((it) => {
        if (intelCat !== "all" && it.cat !== intelCat) return false;
        if (!q) return true;
        return `${it.title} ${it.summary} ${it.tag} ${it.flags.join(" ")}`.toLowerCase().includes(q);
      });
      if (!list.length) {
        const empty = document.createElement("p");
        empty.className = "muted";
        empty.textContent = "No advisories match your search. Try clearing the filter.";
        grid.appendChild(empty);
        return;
      }
      list.forEach((it) => {
        const card = document.createElement("article");
        card.className = "cyber-panel step-card spotlight";
        const meta = document.createElement("div");
        meta.className = "intel-meta mono";
        const num = document.createElement("span");
        num.className = "manifest-num";
        num.textContent = it.num;
        const tag = document.createElement("span");
        tag.className = "hud-sublabel";
        tag.textContent = it.tag;
        meta.append(num, tag);
        const h3 = document.createElement("h3");
        h3.textContent = it.title;
        const p = document.createElement("p");
        p.className = "muted";
        p.textContent = it.summary;
        const ul = document.createElement("ul");
        ul.className = "intel-redflags";
        it.flags.forEach((f) => {
          const li = document.createElement("li");
          li.textContent = f;
          ul.appendChild(li);
        });
        card.append(meta, h3, p, ul);
        grid.appendChild(card);
      });
    }

    view.querySelectorAll("[data-intel-cat]").forEach((btn) => {
      btn.addEventListener("click", () => {
        intelCat = btn.dataset.intelCat;
        view.querySelectorAll("[data-intel-cat]").forEach((b) => b.classList.toggle("active", b === btn));
        renderScamIntel();
      });
    });
    $("intel-search")?.addEventListener("input", renderScamIntel);
    renderScamIntel();

    /* ---- Tab 6: Raw Email Header Analyzer ---- */
    $("hdr-sample-btn")?.addEventListener("click", () => {
      $("hdr-input").value =
        "From: Security Desk <alerts@mybank.com>\n" +
        "Reply-To: Support <verify@evil-domain.xyz>\n" +
        "Return-Path: <bounce@other.tk>\n" +
        "Subject: Urgent Account Verification Required\n" +
        "Date: Mon, 29 Dec 2026 12:00:00 +0000\n" +
        "Authentication-Results: mx.example.com; spf=fail; dkim=fail; dmarc=fail\n" +
        "Received: from mail.evil-domain.xyz (203.0.113.55) by mx.example.com; Mon, 29 Dec 2026 12:00:00 +0000";
      $("hdr-error").hidden = true;
      showToast("Loaded sample spoofed email headers");
    });

    $("hdr-analyze-btn")?.addEventListener("click", async () => {
      const err = $("hdr-error");
      const out = $("hdr-results");
      err.hidden = true;
      const headers = $("hdr-input").value.trim();
      if (!headers) {
        err.textContent = "Please paste raw email headers or load the sample first.";
        err.hidden = false;
        return;
      }
      try {
        const res = await fetch("/api/v1/financial/analyze-headers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ headers }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error?.message || "Header parse failed");

        const authGrid = $("hdr-auth-grid");
        authGrid.innerHTML = "";
        [["SPF", data.auth.spf], ["DKIM", data.auth.dkim], ["DMARC", data.auth.dmarc], ["SIGNAL", `${data.score}/100`]].forEach(([k, v]) => {
          const pill = document.createElement("div");
          const cls = v === "pass" ? "ok" : (v === "fail" || v === "permerror" || (k === "SIGNAL" && data.score >= 50) ? "bad" : "warn");
          pill.className = `hdr-pill ${cls}`;
          const st = document.createElement("strong");
          st.textContent = k;
          const sp = document.createElement("span");
          sp.textContent = String(v).toUpperCase();
          pill.append(st, sp);
          authGrid.appendChild(pill);
        });

        const inds = $("hdr-indicators");
        inds.innerHTML = "";
        (data.indicators || []).forEach((ind) => {
          const card = document.createElement("div");
          card.className = `fin-ind-card sev-${ind.severity}`;
          const top = document.createElement("div");
          top.className = "fin-ind-top";
          const t = document.createElement("strong");
          t.textContent = ind.signal;
          const sev = document.createElement("span");
          sev.className = "fin-ind-sev";
          sev.textContent = ind.severity;
          top.append(t, sev);
          const p = document.createElement("p");
          p.textContent = ind.explanation;
          card.append(top, p);
          inds.appendChild(card);
        });

        $("hdr-hop-count").textContent = String(data.hop_count || 0);
        const hopsList = $("hdr-hops-list");
        hopsList.innerHTML = "";
        (data.hops || []).forEach((h) => {
          const li = document.createElement("li");
          li.textContent = h;
          hopsList.appendChild(li);
        });

        out.hidden = false;
        showToast(`Header check complete: ${data.assessment_label}`);
      } catch (e) {
        err.textContent = e.message || "Could not analyze headers.";
        err.hidden = false;
      }
    });

    /* ---- Tab 7: QR Code Safe Decoder ---- */
    $("qr-decode-btn")?.addEventListener("click", async () => {
      const err = $("qr-error");
      const out = $("qr-results");
      err.hidden = true;
      out.innerHTML = "";
      out.hidden = true;
      const file = $("qr-file-input")?.files?.[0];
      if (!file) {
        err.textContent = "Please select a JPEG, PNG, or WEBP image containing a QR code.";
        err.hidden = false;
        return;
      }
      const fd = new FormData();
      fd.append("file", file);
      const btn = $("qr-decode-btn");
      btn.disabled = true;
      btn.textContent = "Decoding…";
      try {
        const res = await fetch("/api/v1/financial/decode-qr", { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error?.message || "QR decode failed");

        if (!data.codes || !data.codes.length) {
          const empty = document.createElement("p");
          empty.className = "muted";
          empty.textContent = "No QR code or barcode detected in this image.";
          out.appendChild(empty);
        } else {
          data.codes.forEach((c) => {
            const card = document.createElement("div");
            card.className = "qr-card";
            const head = document.createElement("strong");
            head.textContent = `${c.format} ${c.is_url ? "· URL EXTRACTED (NOT VISITED)" : "· TEXT PAYLOAD"}`;
            const code = document.createElement("code");
            code.textContent = c.text;
            card.append(head, code);
            if (c.url_assessment) {
              const p = document.createElement("p");
              p.className = "muted";
              p.textContent = `Static URL Risk: ${c.url_assessment.assessment_label} (${c.url_assessment.score}/100) — Host: ${c.url_assessment.parsed_host}`;
              card.appendChild(p);
            }
            out.appendChild(card);
          });
        }
        out.hidden = false;
        showToast(`Decoded ${data.code_count || 0} code(s) safely in memory`);
      } catch (e) {
        err.textContent = e.message || "Could not decode QR image.";
        err.hidden = false;
      } finally {
        btn.disabled = false;
        btn.textContent = "Decode QR Safely";
      }
    });
  }

  /* ==================== Side-by-Side Multi-Image & SHA-256 Compare ==================== */
  function initMultiImageCompare() {
    const inpA = $("cmp-file-a");
    const inpB = $("cmp-file-b");
    if (!inpA || !inpB) return;
    const stateCmp = { a: null, b: null };

    async function inspectLocal(file, imgId, metaId, key) {
      if (!file) return;
      const buf = await file.arrayBuffer();
      const digest = await crypto.subtle.digest("SHA-256", buf);
      const hash = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
      const url = URL.createObjectURL(file);
      const img = $(imgId);
      img.src = url;
      img.hidden = false;
      await new Promise((res) => { img.onload = res; img.onerror = res; });
      const info = { name: file.name, size: file.size, w: img.naturalWidth, h: img.naturalHeight, hash };
      stateCmp[key] = info;
      $(metaId).textContent = `${info.name} · ${info.w}×${info.h} · ${formatBytes(info.size)} · SHA-256: ${hash.slice(0, 18)}…`;

      const v = $("cmp-verdict");
      if (stateCmp.a && stateCmp.b) {
        v.hidden = false;
        if (stateCmp.a.hash === stateCmp.b.hash) {
          v.textContent = "● BYTE-IDENTICAL MATCH — Both files share the exact same SHA-256 fingerprint.";
        } else {
          const dSize = stateCmp.b.size - stateCmp.a.size;
          v.textContent = `● FILES DIFFER — Different SHA-256 hashes. Size delta: ${dSize >= 0 ? "+" : ""}${formatBytes(dSize)} | Dimensions: ${stateCmp.a.w}×${stateCmp.a.h} vs ${stateCmp.b.w}×${stateCmp.b.h}. (Re-saving or compression changes hashes even without visible edits.)`;
        }
      }
    }

    inpA.addEventListener("change", (e) => inspectLocal(e.target.files?.[0], "cmp-img-a", "cmp-meta-a", "a"));
    inpB.addEventListener("change", (e) => inspectLocal(e.target.files?.[0], "cmp-img-b", "cmp-meta-b", "b"));
  }

  /* ==================== Offline English / Hindi Legal Playbook Toggle ==================== */
  function initLegalLangToggle() {
    const view = $("view-legal");
    if (!view) return;
    const I18N = {
      en: {
        title: "Legal Steps & Reporting",
        lead: "A calm, structured guide to preserving evidence, contacting official portals, and understanding global protections against impersonation and synthetic media.",
        disclaimer: "Disclaimer: Informational guidance only — MinervaAI does not provide legal advice, guarantee outcomes, or replace law enforcement / qualified counsel.",
        s1t: "Preserve Evidence Before Reporting",
        s1d: "Never crop or compress original screenshots. Record the exact URL, username, UTC timestamp, and generate a SHA-256 fingerprint in Forensics Lab to prove files weren't altered.",
        s2t: "File Platform Takedown Reports",
        s2d: "Use each platform's official impersonation, copyright, or non-consensual imagery form first — most platforms respond fastest to direct report IDs backed by clear timestamps.",
        s3t: "Report Financial / Identity Crimes",
        s3d: "If money, threats, extortion, or government impersonation ('digital arrest', fake officials) are involved, report immediately to your national cybercrime portal and bank fraud line.",
      },
      hi: {
        title: "कानूनी कदम और रिपोर्टिंग",
        lead: "सबूत सुरक्षित रखने, आधिकारिक पोर्टल पर शिकायत दर्ज करने, और पहचान के दुरुपयोग या डीपफेक से बचाव के लिए एक शांत, चरणबद्ध मार्गदर्शिका।",
        disclaimer: "अस्वीकरण: केवल सामान्य जानकारी के लिए — MinervaAI कानूनी सलाह नहीं देता, परिणामों की गारंटी नहीं देता, और पुलिस या वकील का विकल्प नहीं है। आपातकालीन वित्तीय साइबर धोखाधड़ी के लिए भारत में तुरंत 1930 पर कॉल करें।",
        s1t: "रिपोर्ट करने से पहले सबूत सुरक्षित रखें",
        s1d: "मूल स्क्रीनशॉट या फ़ाइलों को क्रॉप या कंप्रेस न करें। सही URL, यूज़रनेम, समय दर्ज करें और Forensics Lab से SHA-256 हैश बनाकर रख लें।",
        s2t: "प्लेटफ़ॉर्म टेकडाउन रिपोर्ट दर्ज करें",
        s2d: "सबसे पहले संबंधित प्लेटफ़ॉर्म के आधिकारिक इम्पर्सोनेशन या कॉपीराइट फ़ॉर्म का उपयोग करें और सभी टाइमस्टैम्प व लिंक साथ जोड़ें।",
        s3t: "वित्तीय / पहचान अपराध की रिपोर्ट करें",
        s3d: "यदि पैसे, धमकी, जबरन वसूली या नकली पुलिस/सरकारी अधिकारी ('डिजिटल अरेस्ट') शामिल हैं, तो तुरंत cybercrime.gov.in पर या हेल्पलाइन 1930 पर रिपोर्ट करें।",
      },
    };
    view.querySelectorAll("[data-lang]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const lang = btn.dataset.lang;
        const copy = I18N[lang] || I18N.en;
        view.querySelectorAll("[data-lang]").forEach((b) => b.classList.toggle("active", b === btn));
        const titleEl = $("legal-title");
        titleEl.dataset.orig = copy.title;
        titleEl.textContent = copy.title;
        $("legal-lead").textContent = copy.lead;
        $("legal-disclaimer").textContent = copy.disclaimer;
        if ($("leg-s1-t")) $("leg-s1-t").textContent = copy.s1t;
        if ($("leg-s1-d")) $("leg-s1-d").textContent = copy.s1d;
        if ($("leg-s2-t")) $("leg-s2-t").textContent = copy.s2t;
        if ($("leg-s2-d")) $("leg-s2-d").textContent = copy.s2d;
        if ($("leg-s3-t")) $("leg-s3-t").textContent = copy.s3t;
        if ($("leg-s3-d")) $("leg-s3-d").textContent = copy.s3d;
        showToast(lang === "hi" ? "हिंदी भाषा सक्रिय" : "English language active");
      });
    });
  }

  /* ==================== Laptop-Safe ML Extensions (Heatmap + Text Detector) ==================== */
  function initMlExtras() {
    $("btn-multi-signal")?.addEventListener("click", async () => {
      if (!state.selectedFile) {
        setError("Select an image first", "Choose a JPEG, PNG, or WEBP image above to run a Multi-Signal Report.");
        return;
      }
      setError(null, null);
      const btn = $("btn-multi-signal");
      btn.disabled = true;
      btn.textContent = "Running all 3 signals…";
      const fd = new FormData();
      fd.append("file", state.selectedFile);
      try {
        const res = await fetch("/api/v1/detect/multi-signal", { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error?.message || "Multi-signal report failed");
        const grid = $("ms-grid");
        grid.innerHTML = "";
        const hints = (data.forensics_metadata.software_hints || []).join(", ") || "None";
        [
          ["SMAUG VISUAL", `${(Number(data.visual_model.score) * 100).toFixed(1)}%`],
          ["EXIF / TAGS", `${data.forensics_metadata.exif_count} tags`],
          ["SOFTWARE HINTS", hints.toUpperCase()],
          ["GPS PRIVACY", data.forensics_metadata.gps_present ? "PRESENT" : "CLEAN"],
          ["ELA MEAN DIFF", `${data.ela_compression.stats.mean_diff}`],
          ["SHA-256", `${data.forensics_metadata.sha256.slice(0, 12)}…`],
        ].forEach(([k, v]) => {
          const pill = document.createElement("div");
          pill.className = "hdr-pill";
          const st = document.createElement("strong");
          st.textContent = k;
          const sp = document.createElement("span");
          sp.textContent = v;
          pill.append(st, sp);
          grid.appendChild(pill);
        });
        $("ms-note").textContent = data.honest_note;
        $("multi-signal-results").hidden = false;
        showToast("Multi-Signal Report complete (signals kept separate)");
      } catch (e) {
        setError("Multi-signal report failed", e.message || "Could not complete request.");
      } finally {
        btn.disabled = false;
        btn.textContent = "Multi-Signal Report";
      }
    });

    $("btn-run-heatmap")?.addEventListener("click", async () => {
      const err = $("hm-error");
      const out = $("hm-results");
      err.hidden = true;
      if (!state.selectedFile) {
        err.textContent = "Please select an image in the uploader above first.";
        err.hidden = false;
        return;
      }
      const btn = $("btn-run-heatmap");
      btn.disabled = true;
      btn.textContent = "Computing 3×3 Heatmap…";
      const fd = new FormData();
      fd.append("file", state.selectedFile);
      try {
        const res = await fetch("/api/v1/detect/heatmap", { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error?.message || "Heatmap computation failed");
        $("hm-overlay-img").src = data.overlay_data_uri;
        const mat = $("hm-matrix");
        mat.innerHTML = "";
        (data.regions || []).forEach((reg) => {
          const cell = document.createElement("div");
          const isTop = data.top_region && reg.row === data.top_region.row && reg.col === data.top_region.col;
          cell.className = "hm-cell" + (isTop ? " top" : "");
          cell.textContent = `${reg.delta >= 0 ? "-" : "+"}${Math.abs(reg.delta).toFixed(3)}`;
          cell.title = `Masked score: ${reg.masked_score}`;
          mat.appendChild(cell);
        });
        $("hm-meta").textContent = `Base score: ${Number(data.base_score).toFixed(3)} · Max drop: ${Number(data.max_drop).toFixed(3)} · ${data.inference_ms} ms (${data.device})`;
        out.hidden = false;
        showToast("Region sensitivity heatmap ready");
      } catch (e) {
        err.textContent = e.message || "Could not generate heatmap.";
        err.hidden = false;
      } finally {
        btn.disabled = false;
        btn.textContent = "Generate Region Heatmap";
      }
    });

    $("btn-run-text-det")?.addEventListener("click", async () => {
      const err = $("txt-det-error");
      const out = $("txt-det-results");
      err.hidden = true;
      const text = ($("txt-det-input")?.value || "").trim();
      if (text.length < 40) {
        err.textContent = "Please paste at least 40 characters (~8+ words) for text analysis.";
        err.hidden = false;
        return;
      }
      const btn = $("btn-run-text-det");
      btn.disabled = true;
      btn.textContent = "Analyzing (first run downloads model)…";
      try {
        const res = await fetch("/api/v1/detect/text", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error?.message || "Text analysis failed");
        const pct = Math.round(Number(data.ai_score) * 100);
        $("txt-det-label").textContent = data.prediction_label;
        $("txt-det-score").textContent = `${pct}%`;
        $("txt-det-meta").textContent = `${data.word_count} words · ${data.model.name} · ${data.model.inference_ms} ms (${data.model.device})`;
        const fill = $("txt-det-fill");
        fill.style.width = `${pct}%`;
        fill.style.background = pct >= 75
          ? "linear-gradient(90deg, #ffb703, #ff2a9d)"
          : pct >= 45
            ? "linear-gradient(90deg, #00f0ff, #ffb703)"
            : "linear-gradient(90deg, #00f5a0, #00f0ff)";
        const ul = $("txt-det-limits");
        ul.innerHTML = "";
        (data.limitations || []).forEach((l) => {
          const li = document.createElement("li");
          li.textContent = l;
          ul.appendChild(li);
        });
        out.hidden = false;
        showToast(`Text analysis complete: ${pct}% AI signal`);
      } catch (e) {
        err.textContent = e.message || "Could not analyze text.";
        err.hidden = false;
      } finally {
        btn.disabled = false;
        btn.textContent = "Analyze Text";
      }
    });

    /* ---- Cloud GPU Video Deepfake Frame Scanner ---- */
    async function syncCloudGpuBadge() {
      const badge = $("cloud-gpu-badge");
      if (!badge) return;
      try {
        const res = await fetch("/api/v1/cloud/status");
        const st = await res.json();
        if (st.configured) {
          badge.className = "ready-pill mono";
          badge.textContent = "● CLOUD GPU CONNECTED";
        } else {
          badge.className = "hud-sublabel mono";
          badge.textContent = "CLOUD GPU NOT CONFIGURED";
        }
      } catch {
        badge.className = "hud-sublabel mono";
        badge.textContent = "STATUS UNAVAILABLE";
      }
    }
    syncCloudGpuBadge();

    $("btn-run-video-det")?.addEventListener("click", async () => {
      const err = $("vid-det-error");
      const out = $("vid-det-results");
      err.hidden = true;
      const file = $("vid-file-input")?.files?.[0];
      if (!file) {
        err.textContent = "Please select an MP4, WEBM, or MOV video file (max 50 MB).";
        err.hidden = false;
        return;
      }
      if (file.size > 50 * 1024 * 1024) {
        err.textContent = "Video exceeds the 50 MB Cloud GPU upload limit.";
        err.hidden = false;
        return;
      }
      const btn = $("btn-run-video-det");
      btn.disabled = true;
      btn.textContent = "Scanning frames on Cloud GPU…";
      const fd = new FormData();
      fd.append("file", file);
      try {
        const res = await fetch("/api/v1/cloud/video-detect?sample_fps=1.0&max_frames=20", {
          method: "POST",
          body: fd,
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error?.message || data?.detail || "Video scan failed");
        const peakPct = Math.round(Number(data.peak_ai_score) * 100);
        const avgPct = Math.round(Number(data.avg_ai_score) * 100);
        $("vid-det-label").textContent = peakPct >= 65
          ? "Elevated AI-like frame signal"
          : peakPct >= 40
            ? "Mixed frame signals — review closely"
            : "Lower AI-like frame signals observed";
        $("vid-det-peak").textContent = `${peakPct}%`;
        $("vid-det-meta").textContent = `${data.sampled_frames} frames sampled · AVG ${avgPct}% · ${data.duration_s}s · ${data.inference_ms} ms (${data.device})`;

        const bars = (data.frames || []).slice(0, 12).map((f) => ({
          label: `${Number(f.timestamp_s).toFixed(1)}s`,
          value: Math.round(Number(f.ai_score) * 100),
          color: f.ai_score >= 0.65 ? "#ff2a9d" : (f.ai_score >= 0.4 ? "#ffb703" : "#00f0ff"),
        }));
        requestAnimationFrame(() => drawBarChart("vid-timeline-chart", bars, "%"));

        const ul = $("vid-det-limits");
        ul.innerHTML = "";
        (data.limitations || []).forEach((l) => {
          const li = document.createElement("li");
          li.textContent = l;
          ul.appendChild(li);
        });
        out.hidden = false;
        showToast(`Cloud GPU scanned ${data.sampled_frames} frames`);
      } catch (e) {
        err.textContent = e.message || "Could not complete Cloud GPU video scan.";
        err.hidden = false;
      } finally {
        btn.disabled = false;
        btn.textContent = "Scan Video on Cloud GPU";
      }
    });
  }

  /* ==================== Local Secure Authentication UI ==================== */
  function initAuth() {
    const backdrop = $("auth-backdrop");
    const openBtn = $("btn-auth");
    if (!backdrop || !openBtn) return;

    let mode = "login";
    let currentUser = null;

    function syncHeader() {
      const pill = $("auth-pill-text");
      if (currentUser) {
        const short = (currentUser.display_name || currentUser.email).slice(0, 14).toUpperCase();
        if (pill) pill.textContent = `[ ● ${short} ]`;
        $("auth-signed-out").hidden = true;
        $("auth-signed-in").hidden = false;
        $("auth-user-name").textContent = currentUser.display_name;
        $("auth-user-email").textContent = currentUser.email;
      } else {
        if (pill) pill.textContent = "[ SIGN IN ]";
        $("auth-signed-out").hidden = false;
        $("auth-signed-in").hidden = true;
      }
    }

    function setMode(next) {
      mode = next;
      const isReg = mode === "register";
      $("auth-tab-login").classList.toggle("active", !isReg);
      $("auth-tab-login").setAttribute("aria-selected", String(!isReg));
      $("auth-tab-register").classList.toggle("active", isReg);
      $("auth-tab-register").setAttribute("aria-selected", String(isReg));
      $("auth-name-wrap").hidden = !isReg;
      $("auth-submit-btn").textContent = isReg ? "Create Account" : "Sign In";
      $("auth-password").autocomplete = isReg ? "new-password" : "current-password";
      $("auth-error").hidden = true;
    }

    async function syncFromFirestore(user) {
      if (!user?.uid || !window.MinervaFirebase?.loadVault) return;
      try {
        const cloud = await window.MinervaFirebase.loadVault(user.uid);
        const byId = (arr) => {
          const map = new Map();
          (arr || []).forEach((it) => { if (it?.id || it?.report_id) map.set(it.id || it.report_id, it); });
          return map;
        };
        const incMap = byId([...(cloud.incidents || []), ...state.incidents]);
        const repMap = byId([...(cloud.reports || []), ...state.reports]);
        state.incidents = [...incMap.values()];
        state.reports = [...repMap.values()];
        try {
          localStorage.setItem(STORAGE_INCIDENTS, JSON.stringify(state.incidents));
          localStorage.setItem(STORAGE_REPORTS, JSON.stringify(state.reports));
        } catch {}
        await window.MinervaFirebase.saveVault(user.uid, state.incidents, state.reports);
        updateCounters();
        renderIncidents();
        renderHistory();
      } catch {}
    }

    async function refreshMe() {
      if (window.MinervaFirebase?.ready) return;
      try {
        const res = await fetch("/api/v1/auth/me", { credentials: "same-origin" });
        const data = await res.json();
        currentUser = data.authenticated ? data.user : null;
      } catch {
        currentUser = null;
      }
      syncHeader();
    }

    function attachFirebase() {
      if (!window.MinervaFirebase?.onAuthChange) return;
      window.MinervaFirebase.onAuthChange((user) => {
        currentUser = user;
        state.firebaseUser = user;
        syncHeader();
        if (user) syncFromFirestore(user);
      });
    }
    if (window.MinervaFirebase?.ready) attachFirebase();
    else window.addEventListener("minerva:firebase-ready", attachFirebase, { once: true });

    openBtn.addEventListener("click", () => {
      $("auth-error").hidden = true;
      backdrop.hidden = false;
    });
    $("auth-close")?.addEventListener("click", () => { backdrop.hidden = true; });
    backdrop.addEventListener("click", (e) => { if (e.target === backdrop) backdrop.hidden = true; });
    $("auth-tab-login")?.addEventListener("click", () => setMode("login"));
    $("auth-tab-register")?.addEventListener("click", () => setMode("register"));

    $("auth-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const err = $("auth-error");
      err.hidden = true;
      const email = $("auth-email").value.trim();
      const password = $("auth-password").value;
      const display_name = $("auth-name").value.trim();
      const endpoint = mode === "register" ? "/api/v1/auth/register" : "/api/v1/auth/login";
      const body = mode === "register" ? { email, password, display_name } : { email, password };
      const btn = $("auth-submit-btn");
      btn.disabled = true;
      try {
        if (window.MinervaFirebase?.ready) {
          currentUser = mode === "register"
            ? await window.MinervaFirebase.register(email, password, display_name)
            : await window.MinervaFirebase.login(email, password);
          state.firebaseUser = currentUser;
          await syncFromFirestore(currentUser);
        } else {
          const res = await fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify(body),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data?.error?.message || "Authentication failed");
          currentUser = data.user;
        }
        $("auth-password").value = "";
        syncHeader();
        backdrop.hidden = true;
        showToast(mode === "register" ? `Welcome, ${currentUser.display_name}!` : `Signed in as ${currentUser.display_name}`);
      } catch (ex) {
        err.textContent = ex.message || "Could not sign in.";
        err.hidden = false;
      } finally {
        btn.disabled = false;
      }
    });

    $("auth-logout-btn")?.addEventListener("click", async () => {
      try {
        if (window.MinervaFirebase?.ready) await window.MinervaFirebase.logout();
        else await fetch("/api/v1/auth/logout", { method: "POST", credentials: "same-origin" });
      } catch {}
      currentUser = null;
      state.firebaseUser = null;
      syncHeader();
      backdrop.hidden = true;
      showToast("Signed out");
    });

    refreshMe();
  }

  initScoreExplorer();
  initForensicsLab();
  initFinancialCentre();
  initMultiImageCompare();
  initLegalLangToggle();
  initMlExtras();
  initAuth();
  loadHealth();
})();
