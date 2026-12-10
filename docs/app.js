/*
 * Distributed Multi-Provider Hebrew RTL Community Translation Engine
 * Supports: Google Gemini, OpenAI (ChatGPT), Anthropic (Claude), and Custom OpenAI-Compatible APIs.
 * Features:
 *  - Story-first priority queue (`manifest.json`) + GitHub Issues Claim/Lock (2-hour auto-expiry)
 *  - Smart RPM Rate-Limit auto-backoff vs Daily Quota Exhaustion detection (clean PARTIAL save!)
 *  - Strict Rockstar tag validator (~sl:...~, ~n~, ~1~, ~COLOR_...~, ~INPUT_...~, ~tone~, ~b~, ~s~) + auto-retry
 *  - Automatic localStorage checkpointing after every batch (zero lost work on reload/quota limit)
 */

(() => {
  "use strict";

  const CLAIM_EXPIRY_MS = 20 * 60 * 1000; // 20 minutes (fast auto-unlock if someone drops offline)
  const TOKEN_RE = /~[^~]{1,64}~|<\/?b>/g;
  const HEBREW_RE = /[\u0590-\u05FF]/;
  // Live Google Apps Script Web App URL for 100% Automatic Upload to Google Drive + Live Anti-Collision Locks
  const DRIVE_RELAY_URL = "https://script.google.com/macros/s/AKfycbyCbhqVcL28ebOs8xQm79g4juvW56P0lXcfndpvbm3m4Ku4LYiAUPkBq_zeeLxsuimN/exec";

  const PROVIDERS = {
    gemini: {
      label: 'מפתח Gemini API (<a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">הוצא מפתח ב-15 שניות</a>)',
      placeholder: "AIzaSy... / AQ...",
      models: [
        { id: "gemini-4-neon", name: "1. gemini-4-neon (🏆 Pro בתשלום — איכות עלית + מהיר)", score: 1050, tier: "paid" },
        { id: "gemini-4-hydrogen", name: "2. gemini-4-hydrogen (🏆 חינמי/Pro — Gemini 4 מהיר)", score: 1035, tier: "best" },
        { id: "gemini-4-carbon", name: "3. gemini-4-carbon (🏆 Pro בתשלום — הכי חכם)", score: 1020, tier: "paid" },
        { id: "gemini-3.8-flash", name: "4. gemini-3.8-flash (⭐ Flash 3.8 — מהיר + איכות גבוהה)", score: 1000, tier: "best" },
        { id: "gemini-3.7-flash", name: "5. gemini-3.7-flash (⭐ Flash 3.7 — מהיר + איכות גבוהה)", score: 985, tier: "best" },
        { id: "gemini-3.6-flash", name: "6. gemini-3.6-flash (⭐ Flash 3.6 — מהיר מאוד)", score: 975, tier: "best" },
        { id: "gemini-3.5-flash", name: "7. gemini-3.5-flash (⭐ Flash 3.5 — מהיר + איכות גבוהה)", score: 950, tier: "best" },
        { id: "gemini-3.1-pro-preview", name: "8. gemini-3.1-pro-preview (🏆 Pro בתשלום — גיבוי)", score: 930, tier: "paid" },
        { id: "gemini-3-flash-preview", name: "9. gemini-3-flash-preview (⭐ Flash 3 — גיבוי)", score: 910, tier: "best" },
      ],
    },
    openai: {
      label: 'מפתח OpenAI API (<a href="https://platform.openai.com/api-keys" target="_blank" rel="noopener">platform.openai.com/api-keys</a>)',
      placeholder: "sk-...",
      models: [
        { id: "gpt-6.2-sol", name: "1. gpt-6.2-sol (🏆 Pro בתשלום — מהיר + איכות עלית)", score: 1040, tier: "paid" },
        { id: "gpt-6.1-terra", name: "2. gpt-6.1-terra (🏆 Pro בתשלום — מהיר וטבעי לעברית)", score: 1010, tier: "paid" },
        { id: "gpt-6.2-astra", name: "3. gpt-6.2-astra (🏆 Pro בתשלום — Flagship מקסימום איכות)", score: 980, tier: "paid" },
        { id: "gpt-6.1-sol", name: "4. gpt-6.1-sol (⭐ Pro בתשלום — גיבוי)", score: 950, tier: "paid" },
        { id: "gpt-5.4", name: "5. gpt-5.4 (⭐ Pro בתשלום — גיבוי)", score: 910, tier: "paid" },
      ],
    },
    claude: {
      label: 'מפתח Anthropic Claude API (<a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener">console.anthropic.com</a>)',
      placeholder: "sk-ant-...",
      models: [
        { id: "claude-sonnet-5-5", name: "1. claude-sonnet-5-5 (🏆 Pro בתשלום — מהיר + איכות עלית לעברית!)", score: 1040, tier: "paid" },
        { id: "claude-opus-5-5", name: "2. claude-opus-5-5 (🏆 Pro בתשלום — Flagship)", score: 1010, tier: "paid" },
        { id: "claude-fable-5-2", name: "3. claude-fable-5-2 (🏆 Pro בתשלום — Ultra)", score: 980, tier: "paid" },
        { id: "claude-sonnet-4-6", name: "4. claude-sonnet-4-6 (⭐ Pro בתשלום — גיבוי)", score: 940, tier: "paid" },
        { id: "claude-sonnet-4-5", name: "5. claude-sonnet-4-5 (⭐ Pro בתשלום — גיבוי)", score: 910, tier: "paid" },
      ],
    },
    custom: {
      label: "מפתח API (OpenRouter / DeepSeek / Groq / תואם OpenAI)",
      placeholder: "sk-or-... / gsk_...",
      models: [],
    },
  };
  const liveDiscoveredModels = { gemini: null, openai: null, claude: null };
  const OVERLOAD_COOLDOWN_MS = 3 * 60 * 1000; // Re-check temporarily overloaded top models every 3 minutes
  const overloadedModels = new Map();         // modelId -> timestampMs when it hit 503 high demand
  const quotaExhaustedModels = new Set();     // modelId permanently unavailable/quota-0 for this session
  let lastProbedKeySig = "";
  let userManualModelOverride = false;
  let detectedTierText = "אוטומטי (איכות + מהירות)";
  let detectedTierKind = "";
  let lastUploadedCount = 0;
  let lastBlockQA = null; // { score, verdict, summary, fixedCount }

  // Global app state
  let manifest = null;
  let glossaryText = "";
  let activeClaims = new Map(); // shardId -> { user, url, createdAt }
  let relaySubmitted = new Map(); // shardId -> { status, done, total, last_user }
  let relayLeaderboard = {};
  let currentFilter = "available";
  let currentProvider = localStorage.getItem("g6he_provider") || "gemini";

  let selectedShard = null;     // manifest shard object
  let shardRows = [];           // [{hash, table, text}] remaining rows in docs/shards/Sxxx.tsv
  let translations = new Map(); // hash -> hebrew string (for current shard session)
  let running = false;
  let paused = false;
  let quotaStopped = false;
  let totalTokensUsed = 0;
  let retryCount = 0;
  let startTimeMs = 0;
  let linesTranslatedThisSession = 0;
  let completedShardsThisSession = 0;
  const skippedInSession = new Set();

  const $ = (id) => document.getElementById(id);

  function logLine(msg) {
    const box = $("log-box");
    const ts = new Date().toTimeString().slice(0, 8);
    box.textContent += `\n[${ts}] ${msg}`;
    box.scrollTop = box.scrollHeight;
  }

  function showBanner(id, htmlText) {
    for (const bid of ["quota-banner", "done-banner", "err-banner"]) {
      $(bid).classList.remove("show");
    }
    if (id && htmlText) {
      const el = $(id);
      el.innerHTML = htmlText;
      el.classList.add("show");
    }
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  // ---- Rockstar Tag Validator (exact mirror of tools/rtl_engine.py) ----
  function extractTagCounts(text) {
    const m = String(text).match(TOKEN_RE) || [];
    const map = {};
    for (const tok of m) map[tok] = (map[tok] || 0) + 1;
    return map;
  }

  function validateLineQA(enText, heText) {
    const he = (heText || "").trim();
    if (!he) return { ok: false, reason: "empty" };

    const src = extractTagCounts(enText);
    const dst = extractTagCounts(he);
    const keys = new Set([...Object.keys(src), ...Object.keys(dst)]);
    for (const k of keys) {
      if ((src[k] || 0) !== (dst[k] || 0)) {
        return { ok: false, reason: `tag mismatch (${k})` };
      }
    }

    const alphaCount = (enText.match(/[A-Za-z]/g) || []).length;
    if (alphaCount >= 4 && !HEBREW_RE.test(he)) {
      return { ok: false, reason: "no Hebrew letters" };
    }
    if (enText.length >= 12 && he.length > Math.max(120, enText.length * 4)) {
      return { ok: false, reason: "suspiciously long" };
    }
    return { ok: true, reason: "ok" };
  }

  // ---- Provider UI & persistence ----
  function setupProviderUI(prov) {
    currentProvider = PROVIDERS[prov] ? prov : "gemini";
    localStorage.setItem("g6he_provider", currentProvider);

    document.querySelectorAll(".prov-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.provider === currentProvider);
    });

    const cfg = PROVIDERS[currentProvider];
    $("key-label").innerHTML = cfg.label;
    $("api-key").placeholder = cfg.placeholder;
    $("api-key").value = localStorage.getItem(`g6he_key_${currentProvider}`) || "";

    const isCustom = currentProvider === "custom";
    $("custom-url-wrap").classList.toggle("hidden", !isCustom);
    $("custom-model-wrap").classList.toggle("hidden", !isCustom);
    $("model-select").parentElement.classList.toggle("hidden", isCustom);

    if (!isCustom) {
      const sel = $("model-select");
      const list = liveDiscoveredModels[currentProvider] || cfg.models;
      sel.innerHTML = list
        .map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name)}</option>`)
        .join("");
      const savedModel = localStorage.getItem(`g6he_model_${currentProvider}`);
      if (savedModel && list.some((m) => m.id === savedModel)) {
        sel.value = savedModel;
      } else if (list.length > 0) {
        sel.value = list[0].id;
        localStorage.setItem(`g6he_model_${currentProvider}`, list[0].id);
      }
    } else {
      $("custom-url").value =
        localStorage.getItem("g6he_custom_url") || "https://openrouter.ai/api/v1/chat/completions";
      $("custom-model").value =
        localStorage.getItem("g6he_custom_model") || "google/gemini-3.8-flash";
    }
    userManualModelOverride = false;
    updateActiveModelBar();
  }

  function updateActiveModelBar() {
    const lbl = $("active-model-label");
    const pill = $("active-tier-pill");
    if (!lbl || !pill) return;
    const m = getActiveModel();
    const key = getApiKey();
    if (!key) {
      lbl.textContent = "יזוהה אוטומטית מהמפתח שלך";
      pill.textContent = "אוטומטי (מהיר + איכותי)";
      pill.className = "tier-pill";
      return;
    }
    lbl.textContent = `${currentProvider} / ${m || "auto"}`;
    pill.textContent = detectedTierText;
    pill.className = `tier-pill ${detectedTierKind}`.trim();
  }

  // ---- Dynamic Speed + Quality Scorer (prioritizes fast high-quality models, avoids slow overthinkers!) ----
  function scoreModelForSubtitles(prov, id) {
    const curated = (PROVIDERS[prov]?.models || []).find((m) => m.id === id);
    if (curated) return { score: curated.score, tier: curated.tier || "best", name: curated.name };

    const s = id.toLowerCase();
    let score = 500;
    let tier = "free";
    if (prov === "gemini") {
      const vm = s.match(/gemini-(\d+)(?:\.(\d+))?/);
      const ver = vm ? parseFloat(`${vm[1]}.${vm[2] || 0}`) : 3.0;
      const isLite = s.includes("flash-lite") || s.includes("lite");
      const isFlash = s.includes("flash") && !isLite;
      const isHydrogen = s.includes("hydrogen");
      const isHeavy = s.includes("carbon") || s.includes("neon") || s.includes("argon") || s.includes("pro") || s.includes("ultra");
      if (s.includes("neon")) { score = 1030; tier = "paid"; }
      else if (isHydrogen) { score = 1015; tier = "best"; }
      else if (isFlash) { score = 880 + ver * 25; tier = "best"; }
      else if (s.includes("carbon")) { score = 890; tier = "paid"; }
      else if (isLite) { score = 800 + ver * 20; tier = "free"; }
      else if (isHeavy) { score = 820 + ver * 15; tier = "paid"; }
      else { score = 700 + ver * 15; tier = "best"; }
      if (s.includes("preview") || s.includes("exp")) score -= 18;
      if (/-\d{3,}$/.test(s)) score -= 15;
    } else if (prov === "openai") {
      const isHeavy = s.includes("astra") || /^o[1-9]/.test(s) || s.includes("pro");
      if (s.includes("sol")) { score = 960; tier = "paid"; }
      else if (s.includes("terra")) { score = 940; tier = "paid"; }
      else if (s.includes("luna")) { score = 870; tier = "paid"; }
      else if (s.includes("gpt-5") && !s.includes("nano") && !s.includes("mini")) { score = 830; tier = "paid"; }
      else if (s.includes("mini")) { score = 770; tier = "paid"; }
      else if (isHeavy) { score = 640; tier = "paid"; }
      else { score = 720; tier = "paid"; }
      if (/-\d{4}-\d{2}-\d{2}/.test(s)) score -= 25;
    } else if (prov === "claude") {
      if (s.includes("sonnet")) { score = 960; tier = "paid"; }
      else if (s.includes("haiku")) { score = 900; tier = "paid"; }
      else if (s.includes("opus") || s.includes("fable")) { score = 690; tier = "paid"; }
      else { score = 750; tier = "paid"; }
      if (/-\d{8}$/.test(s)) score -= 20;
    }
    return { score, tier, name: `${id} (זוהה מהמפתח שלך)` };
  }

  // ---- Live Model Discovery directly from Provider /models API ----
  async function fetchLiveModelsForProvider(prov, key) {
    let ids = [];

    if (prov === "gemini") {
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?pageSize=100&key=${encodeURIComponent(key)}`
      );
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw classifyApiError(resp.status, data?.error?.message || `HTTP ${resp.status}`);
      const skipRe = /lite|embedding|image|veo|tts|audio|live|aqa|bison|gecko|robotics|computer-use|banana|decision|deep-research|transcribe|omni|customtools|argon|-latest$|2\.5-|2\.0-|1\.5-|1\.0-/i;
      ids = (data.models || [])
        .filter(
          (m) =>
            Array.isArray(m.supportedGenerationMethods) &&
            m.supportedGenerationMethods.includes("generateContent") &&
            /^models\/gemini-/i.test(m.name || "") &&
            !skipRe.test(m.name || "")
        )
        .map((m) => m.name.replace(/^models\//, ""));
    } else if (prov === "openai") {
      const resp = await fetch("https://api.openai.com/v1/models", {
        headers: { Authorization: `Bearer ${key}` },
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw classifyApiError(resp.status, data?.error?.message || `HTTP ${resp.status}`);
      const skipRe = /mini|nano|luna|audio|realtime|transcribe|tts|whisper|dall-e|embedding|moderation|search|image|sora|codex|instruct|babbage|davinci|gpt-3\.5|-law|-healthcare|-cyber|-rosalind/i;
      ids = (data.data || [])
        .map((m) => m.id)
        .filter((id) => /^(gpt-|chatgpt-)/i.test(id) && !skipRe.test(id));
    } else if (prov === "claude") {
      const resp = await fetch("https://api.anthropic.com/v1/models?limit=50", {
        headers: {
          "x-api-key": key,
          "anthropic-version": "2023-06-01",
          "anthropic-dangerous-direct-browser-access": "true",
        },
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw classifyApiError(resp.status, data?.error?.message || `HTTP ${resp.status}`);
      ids = (data.data || []).map((m) => m.id).filter((id) => /^claude-/i.test(id) && !/haiku/i.test(id));
    } else {
      return [];
    }

    const uniqueIds = [...new Set(ids)];
    const scored = uniqueIds
      .map((id) => ({ id, ...scoreModelForSubtitles(prov, id) }))
      .sort((a, b) => b.score - a.score || b.id.localeCompare(a.id));

    if (scored.length > 0) {
      liveDiscoveredModels[prov] = scored;
      if (currentProvider === prov) {
        const sel = $("model-select");
        sel.innerHTML = scored
          .map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name)}</option>`)
          .join("");
        sel.value = scored[0].id;
        localStorage.setItem(`g6he_model_${prov}`, sel.value);
      }
    }
    return scored;
  }

  // ---- Smart Auto-Probe: Picks the BEST FAST + HIGH-QUALITY model unlocked on this exact key (Paid or Free!) ----
  async function autoSelectBestModel(statusEl) {
    const key = getApiKey();
    const setStatus = (color, txt) => {
      if (statusEl) {
        statusEl.style.color = color;
        statusEl.textContent = txt;
      }
    };
    if (!key) {
      setStatus("var(--red)", "❌ קודם הדבק מפתח API");
      return { ok: false, error: "לא הוזן מפתח API" };
    }

    const testPrompt = 'Return ONLY this exact JSON array: [{"h":"00000001","he":"שלום"}]';
    if (currentProvider === "custom") {
      setStatus("var(--cyan)", `בודק חיבור אל ${getActiveModel()}...`);
      try {
        const res = await callProviderLLM(testPrompt);
        const arr = parseJsonArrayRobust(res.text);
        if (!arr || arr.length < 1) throw new Error("Unexpected response");
        lastProbedKeySig = `${currentProvider}:${key}:${getActiveModel()}`;
        detectedTierText = "מחובר (Custom)";
        detectedTierKind = "free";
        updateActiveModelBar();
        setStatus("var(--teal)", `✅ המפתח תקין ופעיל! (${getActiveModel()})`);
        return { ok: true, model: getActiveModel() };
      } catch (e) {
        setStatus("var(--red)", `❌ נכשל: ${e.message || e}`);
        return { ok: false, error: e.message || String(e) };
      }
    }

    setStatus("var(--cyan)", "טוען מודלים זמינים מהמפתח שלך...");
    let liveList = [];
    try {
      liveList = await fetchLiveModelsForProvider(currentProvider, key);
    } catch (e) {
      if (e?.kind === "auth") {
        setStatus("var(--red)", `❌ מפתח API שגוי: ${e.message || e}`);
        return { ok: false, error: e.message || String(e) };
      }
      // Fallback to curated list if /models endpoint had a temporary CORS/network issue
      liveList = (PROVIDERS[currentProvider]?.models || []).slice();
    }

    if (liveList.length === 0) {
      liveList = (PROVIDERS[currentProvider]?.models || []).slice();
    }

    // Build top-down fast+quality probe queue (up to 9 candidates so Free keys smoothly skip Paid Neon/Carbon -> Hydrogen -> Flash!)
    overloadedModels.clear();
    quotaExhaustedModels.clear();
    const candidates = liveList.slice(0, 9);
    let hitPaidLimit = false;
    let lastErr = "אין מודל פעיל זמין";

    const tryProbeCandidate = async (cand, label) => {
      setStatus("var(--cyan)", label);
      const res = await callProviderLLM(testPrompt, cand.id, 12000);
      const arr = parseJsonArrayRobust(res.text);
      if (arr && arr.length >= 1) {
        $("model-select").value = cand.id;
        localStorage.setItem(`g6he_model_${currentProvider}`, cand.id);
        lastProbedKeySig = `${currentProvider}:${key}`;
        userManualModelOverride = false;

        const isPaidWin = !hitPaidLimit && (currentProvider !== "gemini" || cand.tier === "paid" || cand.score >= 950);
        if (currentProvider === "gemini") {
          detectedTierKind = isPaidWin ? "paid" : "free";
          detectedTierText = isPaidWin
            ? "🏆 הכי איכותי ומהיר (Pro / Premium)"
            : "⭐ המודל החינמי האיכותי והמהיר ביותר";
        } else {
          detectedTierKind = "paid";
          detectedTierText = "🏆 הכי איכותי ומהיר למפתח שלך";
        }
        updateActiveModelBar();
        showBanner(null, "");
        if (!running && $("m-state")) $("m-state").textContent = "מוכן ✅";
        setStatus(
          "var(--teal)",
          `✅ מוכן! נבחר אוטומטית: ${cand.id} (${detectedTierText} מתוך ${liveList.length} מודלים)`
        );
        logLine(`Auto-selected best fast+quality model: ${currentProvider}/${cand.id}.`);
        return true;
      }
      return false;
    };

    for (let i = 0; i < candidates.length; i++) {
      const cand = candidates[i];
      try {
        if (await tryProbeCandidate(cand, `בודק מודל איכותי #${i + 1}: ${cand.id}...`)) {
          return { ok: true, model: cand.id };
        }
      } catch (e) {
        lastErr = e?.message || String(e);
        if (e?.kind === "overloaded" || /high demand|overloaded|503|unavailable|timeout/i.test(lastErr)) {
          overloadedModels.set(cand.id, Date.now());
        } else {
          quotaExhaustedModels.add(cand.id);
        }
        if (e?.kind === "quota_exhausted" || /limit:\s*0|billing|tier|free_tier|quota/i.test(lastErr)) {
          hitPaidLimit = true;
        }
        // Note: key already passed /models; a 403/404/429/503 on one model just means skip to next model!
        logLine(`Probe skipped ${cand.id}: ${lastErr.slice(0, 120)}`);
      }
    }

    // If any unlocked model only hit temporary 503 high demand (e.g. gemini-4-hydrogen), retry it once after 3s!
    if (overloadedModels.size > 0) {
      const retryCands = candidates.filter((c) => overloadedModels.has(c.id));
      setStatus("var(--amber)", `⏳ ${retryCands[0].id} בעומס רגעי — מנסה שוב אוטומטית בעוד 3 שניות...`);
      await new Promise((r) => setTimeout(r, 3000));
      for (const cand of retryCands) {
        try {
          if (await tryProbeCandidate(cand, `בודק שוב את ${cand.id} לאחר המתנה...`)) {
            overloadedModels.delete(cand.id);
            return { ok: true, model: cand.id };
          }
        } catch (e) {
          lastErr = e?.message || String(e);
          logLine(`Probe retry skipped ${cand.id}: ${lastErr.slice(0, 120)}`);
        }
      }
      const busyNames = retryCands.map((c) => c.id).join(", ");
      const friendlyHtml =
        `⏳ <strong>המודל הפנוי במפתח (<code>${escapeHtml(busyNames)}</code>) בעומס רגעי בשרתי גוגל (503 High Demand)</strong> — המפתח תקין לגמרי!<br>` +
        `לחץ שוב על <b>התחל תרגום אוטומטי</b> בעוד כמה שניות (שאר המודלים במפתח כבר סיימו מכסה יומית).`;
      setStatus("var(--amber)", `⏳ ${busyNames} בעומס רגעי (503) — לחץ שוב בעוד כמה שניות.`);
      return { ok: false, kind: "overloaded", error: lastErr, friendlyHtml };
    }

    const isFreeQuota = /free_tier|limit:\s*20|limit:\s*0|quota|exceeded|billing|rate-limit/i.test(lastErr);
    if (isFreeQuota) {
      const friendlyHtml =
        `🟠 <strong>נגמרה המכסה היומית (Quota) במפתח ה-API הזה!</strong> (המפתח תקין, והאתר לא נחסם ב-15% — זו מכסת גוגל על המפתח עצמו).<br>` +
        `💡 <b>שים לב:</b> מנוי Gemini Pro / Google AI Pro נפרד ממכסת ה-API ב-Google AI Studio — בלי חיבור <b>Billing (Pay-as-you-go)</b> לפרויקט ב-AI Studio, גוגל מגבילה את המפתח ל-<b>Free Tier</b> (20 בקשות ביום למודל, וללא גישה ל-<code>gemini-4-neon</code>).<br>` +
        `אפשר לחבר Billing ב-<a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">aistudio.google.com/apikey</a>, או להמתין לאיפוס היומי / להדביק מפתח מחשבון אחר.`;
      setStatus("var(--amber)", "🟠 נגמרה המכסה היומית (Free Tier) של מפתח זה — חבר Billing ב-AI Studio או החלף מפתח.");
      return { ok: false, kind: "quota", error: lastErr, friendlyHtml };
    }

    setStatus("var(--red)", `❌ לא נמצא מודל זמין במפתח זה: ${lastErr}`);
    return { ok: false, kind: "auth", error: lastErr, friendlyHtml: `❌ ${escapeHtml(lastErr)}` };
  }

  function getActiveModel() {
    return currentProvider === "custom" ? $("custom-model").value.trim() : $("model-select").value;
  }

  function getApiKey() {
    return $("api-key").value.trim();
  }

  // ---- Prompt Builder (High-quality cinematic Israeli Hebrew + scene continuity + Glossary) ----
  function buildTranslationPrompt(batchRows) {
    const lines = batchRows.map((r) => `${r.hash}\t${r.text}`).join("\n");
    return (
      "You are an elite Israeli Hebrew game localizer translating main story cinematic subtitles.\n" +
      "RULES (STRICT):\n" +
      "1. Translate EVERY line into natural, sharp, spoken Israeli Hebrew (cinematic/street register — NEVER stiff or literal English idioms; e.g. adapt slang naturally and keep subtitles concise for on-screen reading).\n" +
      "2. Lines are ordered consecutively by scene: use surrounding lines to keep conversation flow, tone, and speaker/listener gender (masculine vs feminine verbs & pronouns) 100% consistent.\n" +
      "3. PRESERVE EVERY control tag VERBATIM in the exact right position: ~sl:...~, ~n~, ~tone~, ~t~, ~b~, ~s~, ~o~, ~r~, ~COLOR_...~, ~INPUT_...~, ~BLIP_...~, ~1~, ~2~, ~1$~, ~a~, <b>, </b>.\n" +
      '4. Preserve quotation marks ("...") around quoted speech, nicknames, or sarcasm (e.g. "mami" -> "מאמי") as normal single double-quotes — translate the words inside cleanly without dropping quotes or doubling them.\n' +
      "5. Output normal logical Hebrew UTF-8 (do NOT reverse letters).\n" +
      "6. Keep names consistent with this glossary:\n" +
      glossaryText +
      "\n\n" +
      '7. Respond ONLY with a valid JSON array (no markdown fences, no commentary): [{"h":"<8-char-hash>","he":"<Hebrew>"}]\n' +
      `Translate all ${batchRows.length} lines below:\n\n` +
      lines
    );
  }

  // ---- Multi-Provider Direct Browser API Callers + Quota Classification ----
  function classifyApiError(status, errMsg) {
    const lower = String(errMsg || "").toLowerCase();
    const isAuth =
      status === 401 ||
      status === 403 ||
      lower.includes("api_key_invalid") ||
      lower.includes("invalid api key") ||
      lower.includes("authentication_error");

    if (isAuth) return { kind: "auth", message: errMsg };

    const isDailyQuota =
      lower.includes("insufficient_quota") ||
      lower.includes("credit balance") ||
      lower.includes("billing") ||
      lower.includes("perday") ||
      lower.includes("requestsperday") ||
      lower.includes("daily") ||
      lower.includes("limit: 0") ||
      lower.includes("quota exceeded for quota metric");

    const isUnavailableModel =
      status === 404 ||
      lower.includes("no longer available") ||
      lower.includes("not found") ||
      lower.includes("does not exist") ||
      lower.includes("deprecated");

    if (status === 402 || isDailyQuota || isUnavailableModel) {
      return { kind: "quota_exhausted", message: errMsg };
    }
    if (
      status === 503 ||
      status === 502 ||
      status === 504 ||
      lower.includes("high demand") ||
      lower.includes("overloaded") ||
      lower.includes("unavailable")
    ) {
      return { kind: "overloaded", message: errMsg };
    }
    if (status === 429 || lower.includes("resource_exhausted") || lower.includes("rate_limit")) {
      return { kind: "rate_limit", message: errMsg };
    }
    return { kind: "other", message: errMsg };
  }

  async function callProviderLLM(promptText, modelOverride, timeoutMs = 35000, expectJsonObject = false) {
    const key = getApiKey();
    const model = modelOverride || getActiveModel();
    if (!key) throw { kind: "auth", message: "לא הוזן מפתח API" };

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const wrapFetch = async (url, opts) => {
      try {
        return await fetch(url, { ...opts, signal: ctrl.signal });
      } catch (fe) {
        if (fe && fe.name === "AbortError") {
          throw { kind: "overloaded", message: `Timeout after ${Math.round(timeoutMs / 1000)}s on ${model}` };
        }
        throw fe;
      } finally {
        clearTimeout(timer);
      }
    };

    if (currentProvider === "gemini") {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
      const genCfg = { responseMimeType: "application/json" };
      if (!expectJsonObject) {
        genCfg.responseSchema = {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: {
              h: { type: "STRING" },
              he: { type: "STRING" },
            },
            required: ["h", "he"],
          },
        };
      }
      // Keep latency blazing fast (no wasted HIGH/XHIGH overthinking on single subtitle lines!)
      if (/gemini-3\.(?:5|1)-flash/i.test(model)) {
        genCfg.thinkingConfig = { thinkingLevel: "MINIMAL" };
      } else if (/gemini-3\.[6-9]-flash|gemini-3-flash|gemini-4-/i.test(model)) {
        genCfg.thinkingConfig = { thinkingLevel: "LOW" };
      }
      const resp = await wrapFetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: promptText }] }],
          generationConfig: genCfg,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        const msg = data?.error?.message || `HTTP ${resp.status}`;
        throw classifyApiError(resp.status, msg);
      }
      const parts = data?.candidates?.[0]?.content?.parts || [];
      const text = parts
        .filter((p) => !p.thought && typeof p.text === "string")
        .map((p) => p.text)
        .join("");
      const tok = (data?.usageMetadata?.totalTokenCount) || 0;
      return { text, tokens: tok };
    }

    if (currentProvider === "openai" || currentProvider === "custom") {
      const url =
        currentProvider === "openai"
          ? "https://api.openai.com/v1/chat/completions"
          : $("custom-url").value.trim();
      const sysMsg = expectJsonObject
        ? "Return ONLY a valid raw JSON object. No markdown fences."
        : "Return ONLY a raw JSON array of objects with keys h and he. No markdown.";
      const payload = {
        model,
        messages: [
          { role: "system", content: sysMsg },
          { role: "user", content: promptText },
        ],
      };
      // OpenAI GPT-5/GPT-6/o-series models reject custom temperature != 1; only send temperature on custom/legacy GPT-4
      if (currentProvider === "custom" || /^gpt-4/i.test(model)) {
        payload.temperature = 0.25;
      }
      const resp = await wrapFetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify(payload),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        const msg = data?.error?.message || data?.message || `HTTP ${resp.status}`;
        throw classifyApiError(resp.status, msg);
      }
      const text = data?.choices?.[0]?.message?.content || "";
      const tok = data?.usage?.total_tokens || 0;
      return { text, tokens: tok };
    }

    if (currentProvider === "claude") {
      const resp = await wrapFetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": key,
          "anthropic-version": "2023-06-01",
          "anthropic-dangerous-direct-browser-access": "true",
        },
        body: JSON.stringify({
          model,
          max_tokens: 8192,
          messages: [{ role: "user", content: promptText }],
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        const msg = data?.error?.message || `HTTP ${resp.status}`;
        throw classifyApiError(resp.status, msg);
      }
      const text = (data?.content || [])
        .filter((c) => c.type === "text" && typeof c.text === "string")
        .map((c) => c.text)
        .join("");
      const tok = (data?.usage?.input_tokens || 0) + (data?.usage?.output_tokens || 0);
      return { text, tokens: tok };
    }

    clearTimeout(timer);
    throw { kind: "other", message: "Unknown provider" };
  }

  function parseJsonArrayRobust(rawText) {
    let s = String(rawText || "").trim();
    s = s.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
    const start = s.indexOf("[");
    const end = s.lastIndexOf("]");
    if (start >= 0 && end > start) s = s.slice(start, end + 1);
    const parsed = JSON.parse(s);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && Array.isArray(parsed.items)) return parsed.items;
    throw new Error("Response JSON is not an array");
  }

  // ---- Live Claims & Submitted Sync (Google Drive Relay + GitHub Issues fallback) ----
  async function refreshGitHubClaims() {
    activeClaims.clear();
    relaySubmitted.clear();
    relayLeaderboard = {};

    // 1. Live Google Drive Relay state (if configured)
    let relaySynced = false;
    if (DRIVE_RELAY_URL) {
      try {
        const r = await fetch(`${DRIVE_RELAY_URL}?action=state&t=${Date.now()}`, { redirect: "follow" });
        if (r.ok) {
          const data = await r.json();
          if (data && data.ok) {
            relaySynced = true;
            const nowMs = Date.now();
            const manifestMap = new Map((manifest?.shards || []).map((s) => [s.id, s]));
            const relayCutoffMs = Date.parse(manifest?.relay_cutoff_at || "2026-12-10T11:16:57Z");
            for (const [sid, info] of Object.entries(data.claims || {})) {
              const ts = info.ts || nowMs;
              if (nowMs - ts > CLAIM_EXPIRY_MS) continue; // Auto-expire stale locks after 20 minutes
              activeClaims.set(sid, { user: info.user || "מתנדב", url: "", createdAt: ts });
            }
            for (const [sid, info] of Object.entries(data.submitted || {})) {
              // Ignore Relay entries from before the cutoff OR already merged into manifest.json (never hides unmerged Drive uploads!)
              if (relayCutoffMs && info?.ts && info.ts < relayCutoffMs) continue;
              const sh = manifestMap.get(sid);
              if (sh && (sh.status === "done" || (sh.done >= (Number(info.done) || 0) && info.status !== "COMPLETE"))) continue;
              relaySubmitted.set(sid, info);
            }
            relayLeaderboard = {};
            for (const sub of relaySubmitted.values()) {
              const u = String(sub.last_user || "").trim();
              if (!u || u.startsWith("_")) continue;
              relayLeaderboard[u] = (relayLeaderboard[u] || 0) + (Number(sub.done) || 0);
            }
            logLine(`Synced Drive Relay: ${activeClaims.size} active lock(s), ${relaySubmitted.size} live post-sync upload(s).`);
          }
        }
      } catch (e) {
        logLine(`Drive Relay sync skipped: ${e.message || e}`);
      }
    }

    // 2. GitHub Issues claims fallback (only needed when Drive Relay is unavailable)
    if (relaySynced || !manifest || !manifest.repo) return;
    try {
      const url = `https://api.github.com/repos/${manifest.repo}/issues?labels=claim&state=open&per_page=100`;
      const resp = await fetch(url, { headers: { Accept: "application/vnd.github+json" } });
      if (!resp.ok) return;
      const issues = await resp.json();
      const now = Date.now();
      for (const iss of issues) {
        const created = Date.parse(iss.created_at || "");
        if (!Number.isFinite(created) || now - created > CLAIM_EXPIRY_MS) continue;
        const matches = String(iss.title || "").toUpperCase().match(/\bS\d{3}\b/g) || [];
        for (const sid of matches) {
          if (!activeClaims.has(sid)) {
            activeClaims.set(sid, {
              user: iss.user?.login || "מתנדב",
              url: iss.html_url,
              createdAt: created,
            });
          }
        }
      }
    } catch (e) {
      logLine(`GitHub claims skipped: ${e.message || e}`);
    }
  }

  async function autoUploadToDrive(payload) {
    if (!DRIVE_RELAY_URL || !payload || !selectedShard) return false;
    try {
      $("submit-hint").innerHTML = "☁️ מעלה אוטומטית ל-Google Drive...";
      const resp = await fetch(DRIVE_RELAY_URL, {
        method: "POST",
        redirect: "follow",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({
          action: "submit",
          shard: selectedShard.id,
          user: payload.contrib,
          status: payload.statusStr,
          done: payload.done,
          total: payload.total,
          content: payload.content,
        }),
      });
      const data = await resp.json();
      if (data && data.ok) {
        lastUploadedCount = Math.max(lastUploadedCount, payload.done);
        $("submit-hint").innerHTML =
          `✅ <strong>הועלה אוטומטית ל-Google Drive בהצלחה!</strong> (<code>${escapeHtml(data.saved_file)}</code> — ${payload.statusStr} ${payload.done}/${payload.total}) — אין צורך להעתיק או לשלוח כלום!`;
        logLine(`AUTO-UPLOADED TO GOOGLE DRIVE: ${data.saved_file} (${payload.statusStr})`);
        await refreshGitHubClaims();
        renderDashboard();
        renderShardGrid();
        return true;
      }
      throw new Error(data?.error || "Upload failed");
    } catch (e) {
      $("submit-hint").innerHTML = `⚠️ העלאה אוטומטית נכשלה (${escapeHtml(e.message || e)}) — השתמש בכפתור ההורדה למטה.`;
      logLine(`Drive auto-upload error: ${e.message || e}`);
      return false;
    }
  }

  async function claimShardOnRelay(sid) {
    if (!DRIVE_RELAY_URL) return true;
    const user = $("contributor-name").value.trim() || "מתנדב";
    try {
      const resp = await fetch(DRIVE_RELAY_URL, {
        method: "POST",
        redirect: "follow",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ action: "claim", shard: sid, user }),
      });
      const data = await resp.json();
      if (data && data.ok) {
        logLine(`Locked ${sid} automatically on Drive Relay for 20m (${user}).`);
        return true;
      }
      if (data && data.error === "already_claimed") {
        showBanner("err-banner", `⚠️ בלוק ${sid} כבר נתפס כרגע ע"י <b>${escapeHtml(data.claimed_by)}</b> — מדלג אוטומטית לבלוק פנוי אחר!`);
        return false;
      }
    } catch (e) {
      logLine(`Relay claim skipped: ${e.message || e}`);
    }
    return true;
  }

  function isOwnClaim(sid) {
    const claim = activeClaims.get(sid);
    if (!claim) return false;
    const me = ($("contributor-name")?.value.trim() || "מתנדב").toLowerCase();
    return String(claim.user || "").trim().toLowerCase() === me;
  }

  // ---- Render Dashboard, Leaderboard & Shard Grid ----
  function effectiveShardStatus(sh) {
    if (sh.status === "done") return "done";
    const sub = relaySubmitted.get(sh.id);
    if (sub && sub.status === "COMPLETE") return "done";
    if (activeClaims.has(sh.id)) return "claimed";
    if (sub && sub.status === "PARTIAL") return "partial";
    return sh.status; // 'partial' or 'todo'
  }

  function renderDashboard() {
    if (!manifest) return;
    // Include live Google Drive uploads not yet merged into manifest.json so progress updates in real time!
    let liveExtraUnique = 0;
    for (const sh of manifest.shards) {
      const sub = relaySubmitted.get(sh.id);
      if (!sub || sh.status === "done") continue;
      if (sub.status === "COMPLETE") {
        liveExtraUnique += sh.remaining;
      } else if (sub.done > sh.done) {
        liveExtraUnique += Math.min(sh.total, sub.done) - sh.done;
      }
    }
    const pbox = $("priorities-box");
    pbox.innerHTML = manifest.priorities
      .map((p) => {
        const effGameDone = p.active ? Math.min(p.total_game_lines, p.done_game_lines + liveExtraUnique) : p.done_game_lines;
        const effCommDone = p.active ? Math.min(p.community_total_unique, p.community_done_unique + liveExtraUnique) : p.community_done_unique;
        const pct = p.total_game_lines ? (100 * effGameDone) / p.total_game_lines : 0;
        const fillCol =
          p.id === 1
            ? "linear-gradient(90deg, var(--pink), var(--purple))"
            : p.id === 2
              ? "var(--cyan)"
              : "var(--amber)";
        const extra = p.active
          ? `<div style="font-size:11px; color:var(--muted); margin-top:4px">קהילה (בלוקים): ${effCommDone.toLocaleString()} / ${p.community_total_unique.toLocaleString()} שורות ייחודיות</div>`
          : "";
        return `
          <div class="prio-item ${p.active ? "active" : "locked"}">
            <div class="prio-head">
              <span>${p.active ? "🔥 " : "🔒 "}${escapeHtml(p.title)}</span>
              <span class="prio-nums">${effGameDone.toLocaleString()} / ${p.total_game_lines.toLocaleString()} (${pct.toFixed(2)}%)</span>
            </div>
            <div class="track"><div class="fill" style="width:${Math.min(100, Math.max(pct, effGameDone ? 0.5 : 0)).toFixed(2)}%; background:${fillCol}"></div></div>
            ${extra}
          </div>`;
      })
      .join("");

    let cDone = 0, cPartial = 0, cClaimed = 0, cTodo = 0;
    for (const sh of manifest.shards) {
      const st = effectiveShardStatus(sh);
      if (st === "done") cDone++;
      else if (st === "claimed") cClaimed++;
      else if (st === "partial") cPartial++;
      else cTodo++;
    }
    $("st-done").textContent = cDone;
    $("st-partial").textContent = cPartial;
    $("st-claimed").textContent = cClaimed;
    $("st-todo").textContent = cTodo;

    const lb = $("leaderboard-box");
    const combinedLb = new Map();
    for (const row of manifest.leaderboard || []) {
      combinedLb.set(row.name, (combinedLb.get(row.name) || 0) + row.lines);
    }
    for (const [name, cnt] of Object.entries(relayLeaderboard || {})) {
      if (name.startsWith("_")) continue; // hide internal self-test markers
      combinedLb.set(name, (combinedLb.get(name) || 0) + (Number(cnt) || 0));
    }
    const sortedLb = [...combinedLb.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
    if (sortedLb.length > 0) {
      lb.innerHTML = sortedLb
        .map(
          ([name, lines], idx) =>
            `<li><span>${idx === 0 ? "🥇" : idx === 1 ? "🥈" : idx === 2 ? "🥉" : `#${idx + 1}`} ${escapeHtml(name)}</span><span class="lb-lines">${lines.toLocaleString()} שורות</span></li>`
        )
        .join("");
    } else {
      lb.innerHTML = '<li style="color:var(--muted)">עדיין אין תרומות קהילתיות — תהיה הראשון!</li>';
    }
    $("manifest-updated").textContent = `עודכן לאחרונה: ${manifest.updated_at} | ריפו: ${manifest.repo || "local"}`;
  }

  function renderShardGrid() {
    if (!manifest) return;
    const q = $("shard-search").value.trim().toUpperCase();
    const grid = $("shard-grid");

    const filtered = manifest.shards.filter((sh) => {
      const st = effectiveShardStatus(sh);
      if (q && !sh.id.includes(q) && !sh.code.includes(q)) return false;
      if (currentFilter === "available") return st === "todo" || st === "partial";
      if (currentFilter === "partial") return st === "partial";
      if (currentFilter === "claimed") return st === "claimed";
      if (currentFilter === "done") return st === "done";
      return true;
    });

    grid.innerHTML = filtered
      .map((sh) => {
        const st = effectiveShardStatus(sh);
        const sub = relaySubmitted.get(sh.id);
        const liveRem =
          st === "done"
            ? 0
            : sub && sub.status === "PARTIAL" && sub.done > sh.done
              ? Math.max(0, sh.total - sub.done)
              : sh.remaining;
        const icon = st === "done" ? "✅" : st === "claimed" ? "🟡" : st === "partial" ? "🟠" : "🟢";
        const meta =
          st === "done"
            ? `${sh.total}/${sh.total}`
            : st === "partial"
              ? `נותרו ${liveRem}/${sh.total}`
              : st === "claimed"
                ? `תפוס (${activeClaims.get(sh.id)?.user || ""})`
                : `${sh.remaining} שורות`;
        const selCls = selectedShard && selectedShard.id === sh.id ? "selected" : "";
        return `<div class="shard-chip st-${st} ${selCls}" data-sid="${sh.id}">
          <span class="sid">${icon} ${sh.id}</span>
          <span class="smeta">${escapeHtml(meta)}</span>
        </div>`;
      })
      .join("");
  }

  // ---- LocalStorage per-shard resume ----
  function localStoreKey(sid) {
    return `g6he_prog_${sid}`;
  }

  function saveLocalProgress() {
    if (!selectedShard) return;
    const obj = Object.fromEntries(translations.entries());
    localStorage.setItem(localStoreKey(selectedShard.id), JSON.stringify(obj));
  }

  function loadLocalProgress(sid) {
    translations.clear();
    try {
      const raw = localStorage.getItem(localStoreKey(sid));
      if (!raw) return;
      const obj = JSON.parse(raw);
      for (const [k, v] of Object.entries(obj)) {
        if (typeof v === "string" && v.trim()) translations.set(k, v);
      }
    } catch (_) {}
  }

  // ---- Load a Shard TSV from docs/shards/<SID>.tsv ----
  async function selectShardById(rawInput) {
    if (!manifest) return;
    const norm = String(rawInput || "").trim().toUpperCase();
    const m = norm.match(/S\d{3}/);
    const sid = m ? m[0] : norm;
    const sh = manifest.shards.find((s) => s.id === sid || s.code === norm);
    if (!sh) {
      showBanner("err-banner", `❌ לא נמצא בלוק תואם לקוד: <code>${escapeHtml(rawInput)}</code>`);
      return;
    }

    selectedShard = sh;
    quotaStopped = false;
    showBanner(null, "");
    renderShardGrid();

    const resp = await fetch(`shards/${sh.id}.tsv?v=${Date.now()}`);
    if (!resp.ok) {
      showBanner("err-banner", `❌ שגיאה בטעינת קובץ הבלוק <code>shards/${sh.id}.tsv</code>`);
      return;
    }
    const text = await resp.text();
    const lines = text.split(/\r?\n/).filter((l) => l.length > 0);
    shardRows = [];
    for (let i = 1; i < lines.length; i++) {
      const parts = lines[i].split("\t");
      if (parts.length >= 3) {
        // Shards are raw unquoted TSV — preserve all real in-game speech quotes verbatim!
        shardRows.push({ hash: parts[0].trim().toLowerCase(), table: parts[1].trim(), text: parts.slice(2).join("\t") });
      }
    }

    loadLocalProgress(sh.id);
    // Keep only hashes belonging to this shard
    const validHashes = new Set(shardRows.map((r) => r.hash));
    for (const k of [...translations.keys()]) {
      if (!validHashes.has(k)) translations.delete(k);
    }

    const claim = activeClaims.get(sh.id);
    const claimLink = claim?.url ? ` (<a href="${claim.url}" target="_blank">לצפייה</a>)` : "";
    const claimNote = claim
      ? isOwnClaim(sh.id)
        ? `<br>🔄 <strong>ממשיך את הבלוק הפתוח שלך</strong> (נעול כרגע על שמך: <b>${escapeHtml(claim.user)}</b>).`
        : `<br>⚠️ <strong>שים לב:</strong> בלוק זה פעיל כרגע אצל <b>${escapeHtml(claim.user)}</b>${claimLink} — בהפעלה האתר ידלג אוטומטית לבלוק פנוי.`
      : "";
    const partialNote =
      sh.status === "partial"
        ? ` | 🟠 <strong>בלוק חלקי:</strong> כבר הושלמו ${sh.done} שורות ע"י מתנדב קודם — נותרו רק <b>${shardRows.length}</b> שורות להשלמה!`
        : "";

    const sb = $("selected-shard-banner");
    sb.innerHTML = `📌 בלוק פעיל: <strong>${sh.id}</strong> (קוד: <code>${sh.code}</code>) — <strong>${shardRows.length}</strong> שורות להשלמה (שמירה מקומית: <span id="banner-local-cnt">${translations.size}</span> שורות)${partialNote}${claimNote}`;
    sb.classList.add("show");

    lastUploadedCount = translations.size; // Only auto-save NEW lines translated in this session (never re-upload stale localStorage on tab close!)
    lastBlockQA = null;
    $("btn-start").disabled = running || shardRows.length === 0;
    const clearBtn = $("btn-clear-local");
    if (clearBtn) clearBtn.disabled = false;
    updateRunMetrics();
    renderPreviewRows();
    logLine(`Loaded ${sh.id} (${sh.code}): ${shardRows.length} remaining lines, ${translations.size} resumed from localStorage.`);
  }

  function updateRunMetrics() {
    const total = shardRows.length;
    const done = translations.size;
    const rem = Math.max(0, total - done);
    const pct = total ? (100 * done) / total : 0;

    $("run-progress-label").textContent = selectedShard
      ? `בלוק ${selectedShard.id} (${selectedShard.code})`
      : "מוכן להפעלה אוטומטית";
    $("run-progress-nums").textContent = `${done} / ${total} (${pct.toFixed(1)}%)`;
    $("run-progress-fill").style.width = `${pct.toFixed(1)}%`;
    const blc = $("banner-local-cnt");
    if (blc) blc.textContent = done;

    $("m-done").textContent = done;
    $("m-rem").textContent = rem;
    $("m-tokens").textContent = totalTokensUsed.toLocaleString();
    $("m-retries").textContent = retryCount;

    if (startTimeMs > 0 && linesTranslatedThisSession > 0) {
      const mins = Math.max(0.05, (Date.now() - startTimeMs) / 60000);
      $("m-speed").textContent = `${Math.round(linesTranslatedThisSession / mins)} / min`;
    }

    const canExport = done > 0;
    const driveBtn = $("btn-upload-drive");
    if (driveBtn) {
      driveBtn.classList.toggle("hidden", !DRIVE_RELAY_URL);
      driveBtn.disabled = !canExport;
    }
    const dlBtn = $("btn-download");
    if (dlBtn) dlBtn.disabled = !canExport;

    const hint = $("submit-hint");
    if (hint) {
      if (canExport && selectedShard) {
        const isComplete = rem === 0;
        const statusLabel = isComplete
          ? `✅ COMPLETE (${done}/${total})`
          : `🟠 PARTIAL (${done}/${total} — נותרו ${rem} למתנדב הבא!)`;
        hint.innerHTML = `סטטוס שמירה: <strong>${statusLabel}</strong>`;
      } else {
        hint.textContent = "";
      }
    }
  }

  function renderPreviewRows() {
    const tbody = $("preview-tbody");
    const entries = [...translations.entries()].slice(-12).reverse();
    if (entries.length === 0) {
      tbody.innerHTML = '<tr><td colspan="3" style="text-align:center; color:var(--muted)">השורות המתורגמות יופיעו כאן בזמן אמת...</td></tr>';
      return;
    }
    const enMap = new Map(shardRows.map((r) => [r.hash, r.text]));
    tbody.innerHTML = entries
      .map(
        ([h, he]) =>
          `<tr><td class="h">${h}</td><td class="en">${escapeHtml((enMap.get(h) || "").slice(0, 110))}</td><td class="he">${escapeHtml(he.slice(0, 110))}</td></tr>`
      )
      .join("");
  }

  // ---- Main Translation Loop with Smart RPM Backoff + Daily Quota Exhaustion Stop ----
  async function sleepCountdown(sec, label) {
    for (let s = sec; s > 0; s--) {
      if (!running || paused) return false;
      $("m-state").textContent = `${label} (${s}s)`;
      await new Promise((r) => setTimeout(r, 1000));
    }
    return running && !paused;
  }

  async function pickNextFreeShard() {
    if (!manifest) return null;
    await refreshGitHubClaims();
    renderDashboard();
    renderShardGrid();
    const pick =
      // 1st priority: resume this volunteer's own active locked shard (so reload never strands their block!)
      manifest.shards.find((s) => !skippedInSession.has(s.id) && effectiveShardStatus(s) === "claimed" && isOwnClaim(s.id)) ||
      // 2nd priority: finish open PARTIAL shards cleanly
      manifest.shards.find((s) => !skippedInSession.has(s.id) && effectiveShardStatus(s) === "partial") ||
      // 3rd priority: next free TODO shard
      manifest.shards.find((s) => !skippedInSession.has(s.id) && effectiveShardStatus(s) === "todo");
    return pick || null;
  }

  // ---- End-of-Block Volunteer AI Quality Review + Auto-Polish (runs on volunteer's own key!) ----
  async function runEndOfBlockQualityAudit() {
    if (!selectedShard || translations.size < 15) return null;
    const pairs = shardRows
      .filter((r) => translations.has(r.hash))
      .map((r) => ({ h: r.hash, en: r.text, he: translations.get(r.hash) }));
    if (pairs.length < 15) return null;

    // Pick 35 stratified lines (25 spread across the block + 10 longest dialogue lines)
    const maxSample = Math.min(35, pairs.length);
    const chosen = new Set();
    const step = pairs.length / Math.min(25, maxSample);
    for (let i = 0; i < Math.min(25, maxSample); i++) chosen.add(Math.floor(i * step));
    const byLen = pairs.map((p, idx) => ({ idx, len: p.en.length })).sort((a, b) => b.len - a.len);
    for (const item of byLen) {
      if (chosen.size >= maxSample) break;
      chosen.add(item.idx);
    }
    const sample = [...chosen].sort((a, b) => a - b).map((i) => pairs[i]);
    const sampleMap = new Map(sample.map((s) => [s.h, s]));

    const linesTxt = sample.map((s) => `${s.h}\tEN: ${s.en}\tHE: ${s.he}`).join("\n");
    const qaPrompt =
      "You are a strict Lead Hebrew Game Localization QA Editor reviewing GTA VI story subtitles.\n" +
      `Review these ${sample.length} translated lines from shard ${selectedShard.id}.\n` +
      "1. Rate overall quality from 1.0 to 10.0 (natural spoken Israeli Hebrew, accurate male/female gender, GTA slang, intact tags & quotes).\n" +
      "2. For any weak, robotic, literal, or gender-wrong line (up to 10 max), provide an improved Hebrew translation in `fixes` preserving ALL Rockstar tags (~...~) verbatim.\n" +
      'Respond ONLY with raw JSON: {"score": 8.7, "verdict": "PASS", "summary_he": "סיכום קצר בעברית", "fixes": [{"h": "hash", "he": "תרגום משופר"}]}\n\n' +
      linesTxt;

    $("m-state").textContent = "בודק איכות AI...";
    logLine(`[${selectedShard.id}] Running end-of-block AI quality audit on ${sample.length} lines...`);
    try {
      const res = await callProviderLLM(qaPrompt, undefined, 35000, true);
      totalTokensUsed += res.tokens || 0;
      let raw = String(res.text || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
      const a = raw.indexOf("{");
      const b = raw.lastIndexOf("}");
      if (a >= 0 && b > a) raw = raw.slice(a, b + 1);
      const obj = JSON.parse(raw);

      let fixedCount = 0;
      for (const fx of obj.fixes || []) {
        const h = String(fx?.h || fx?.hash || "").trim().toLowerCase();
        const he = String(fx?.he || fx?.hebrew || "").trim();
        const orig = sampleMap.get(h);
        if (orig && he && he !== orig.he && validateLineQA(orig.en, he).ok) {
          translations.set(h, he);
          fixedCount++;
        }
      }
      if (fixedCount > 0) {
        saveLocalProgress();
        renderPreviewRows();
      }

      const score = Number(obj.score);
      const cleanScore = Number.isFinite(score) ? Math.max(1, Math.min(10, score)) : null;
      const verdict = cleanScore !== null ? (cleanScore >= 7.5 ? "PASS" : "LOW_QUALITY") : "PASS";
      const summary = String(obj.summary_he || "").replace(/[\r\n\t]+/g, " ").slice(0, 140);
      lastBlockQA = { score: cleanScore, verdict, summary, fixedCount };
      logLine(
        `[${selectedShard.id}] AI Quality Audit: ${cleanScore !== null ? cleanScore.toFixed(1) + "/10" : "OK"} (${verdict}, auto-polished ${fixedCount} line(s)) — ${summary}`
      );
      return lastBlockQA;
    } catch (e) {
      lastBlockQA = { score: null, verdict: "SKIPPED", summary: "", fixedCount: 0 };
      logLine(`[${selectedShard.id}] End-of-block AI QA skipped (${e?.message || e}) — uploading translations safely.`);
      return null;
    }
  }

  async function runTranslationLoop() {
    const key = getApiKey();
    if (!key) {
      showBanner("err-banner", "❌ נא להזין מפתח API בשלב 1 לפני שמתחילים.");
      return;
    }

    running = true;
    paused = false;
    quotaStopped = false;
    $("btn-start").disabled = true;
    // Automatically pick the best fast+high-quality model for this key if not probed yet (unless user manually picked one)
    const keySig = `${currentProvider}:${key}`;
    if (currentProvider !== "custom" && !userManualModelOverride && lastProbedKeySig !== keySig) {
      $("m-state").textContent = "מאתר מודל...";
      const probe = await autoSelectBestModel($("test-key-status"));
      if (!probe.ok) {
        running = false;
        if (probe.kind === "quota") {
          $("m-state").textContent = "מכסה נגמרה 🟠";
          showBanner("quota-banner", probe.friendlyHtml || `🟠 ${escapeHtml(probe.error)}`);
        } else if (probe.kind === "overloaded") {
          $("m-state").textContent = "עומס זמני ⏳";
          showBanner("quota-banner", probe.friendlyHtml || `⏳ ${escapeHtml(probe.error)}`);
        } else {
          $("m-state").textContent = "שגיאת מפתח ❌";
          showBanner("err-banner", probe.friendlyHtml || `❌ ${escapeHtml(probe.error)}`);
        }
        $("btn-start").disabled = false;
        return;
      }
    }

    if (!selectedShard || shardRows.length === 0 || translations.size >= shardRows.length) {
      $("m-state").textContent = "בוחר בלוק...";
      const nextSh = await pickNextFreeShard();
      if (!nextSh) {
        running = false;
        showBanner("done-banner", "🎉 כל בלוקי הסיפור תפוסים או הושלמו! תודה ענקית!");
        $("btn-start").disabled = false;
        return;
      }
      await selectShardById(nextSh.id);
    }

    if (startTimeMs === 0) startTimeMs = Date.now();
    showBanner(null, "");
    $("btn-start").disabled = true;
    $("btn-pause").disabled = false;

    const batchSize = parseInt($("batch-size")?.value || "40", 10) || 40;
    let consecutive429 = 0;
    let consecutive503 = 0;
    let lastUpgradeCheckMs = Date.now();

    function getLivePool() {
      return liveDiscoveredModels[currentProvider] || PROVIDERS[currentProvider]?.models || [];
    }

    function pickNextHealthyModel(curModel) {
      if (currentProvider === "custom" || userManualModelOverride) return null;
      const now = Date.now();
      const livePool = getLivePool();
      // 1st priority: healthy models not quota-exhausted and not in recent 503 cooldown
      const fresh = livePool.find(
        (m) =>
          m.id !== curModel &&
          !quotaExhaustedModels.has(m.id) &&
          (!overloadedModels.has(m.id) || now - overloadedModels.get(m.id) >= OVERLOAD_COOLDOWN_MS)
      );
      if (fresh) return fresh;
      // 2nd priority: oldest-overloaded model not quota-exhausted (in case every model spiked briefly)
      const candidates = livePool
        .filter((m) => m.id !== curModel && !quotaExhaustedModels.has(m.id))
        .sort((a, b) => (overloadedModels.get(a.id) || 0) - (overloadedModels.get(b.id) || 0));
      return candidates[0] || null;
    }

    // Periodically check (every 3 min) if a HIGHER-RANKED faster/better model recovered from 503 high demand!
    function pickHigherModelToRecheck() {
      if (currentProvider === "custom" || userManualModelOverride) return null;
      const now = Date.now();
      if (now - lastUpgradeCheckMs < OVERLOAD_COOLDOWN_MS) return null;
      const livePool = getLivePool();
      const curIdx = livePool.findIndex((m) => m.id === getActiveModel());
      if (curIdx <= 0) return null; // Already running on the #1 ranked model!
      for (let i = 0; i < curIdx; i++) {
        const cand = livePool[i];
        if (quotaExhaustedModels.has(cand.id)) continue;
        const last503 = overloadedModels.get(cand.id) || 0;
        if (now - last503 >= OVERLOAD_COOLDOWN_MS) {
          return cand;
        }
      }
      return null;
    }

    async function waitForInternetReconnect() {
      $("m-state").textContent = "📡 ממתין לאינטרנט...";
      logLine("Network offline detected — waiting automatically for internet to reconnect (all local progress is safe)...");
      while (running && !paused && !navigator.onLine) {
        await new Promise((r) => setTimeout(r, 2000));
      }
      if (running && !paused) {
        logLine("Internet reconnected! Resuming translation automatically...");
        $("m-state").textContent = `מתרגם ${selectedShard.id}...`;
      }
      return running && !paused;
    }

    while (running && !paused) {
      $("m-state").textContent = `נועל ${selectedShard.id}...`;
      const claimOk = await claimShardOnRelay(selectedShard.id);
      if (!claimOk) {
        skippedInSession.add(selectedShard.id);
        if ($("chk-auto-next").checked) {
          logLine(`${selectedShard.id} is claimed — auto-picking next free shard...`);
          const nextSh = await pickNextFreeShard();
          if (!nextSh) {
            running = false;
            showBanner("done-banner", "🎉 אין כרגע עוד בלוקים פנויים — תודה ענקית!");
            break;
          }
          await selectShardById(nextSh.id);
          continue;
        }
        running = false;
        $("m-state").textContent = "בלוק תפוס";
        break;
      }
      let effectiveConcurrency = Math.max(1, Math.min(30, parseInt($("concurrency-select")?.value || "2", 10) || 2));
      const inFlightHashes = new Set();
      let pauseUntilMs = 0;
      let last429HandledMs = 0;
      let shardFinishedCleanly = false;
      $("m-state").textContent = `מתרגם ${selectedShard.id} (${effectiveConcurrency}x)...`;
      logLine(`[${selectedShard.id}] Starting parallel worker pool: ${effectiveConcurrency}x concurrent batches (batchSize=${batchSize}).`);

      async function waitSharedCooldown() {
        while (running && !paused && Date.now() < pauseUntilMs) {
          const remSec = Math.max(1, Math.ceil((pauseUntilMs - Date.now()) / 1000));
          $("m-state").textContent = `המתנה (${remSec}s)...`;
          await new Promise((r) => setTimeout(r, 1000));
        }
      }

      async function runWorker(workerId) {
        // Light stagger (120ms apart) so up to 30 parallel workers launch smoothly without burst spikes
        if (workerId > 1) {
          await new Promise((r) => setTimeout(r, (workerId - 1) * 120));
        }
        const tag = effectiveConcurrency > 1 ? `[${selectedShard.id}][W${workerId}]` : `[${selectedShard.id}]`;

        while (running && !paused) {
          if (workerId > effectiveConcurrency) break; // stepped down due to 429 rate limit
          if (Date.now() < pauseUntilMs) {
            await waitSharedCooldown();
            if (!running || paused) break;
          }
          if (!navigator.onLine) {
            const backOnline = await waitForInternetReconnect();
            if (!backOnline) break;
          }

          // Claim a disjoint batch of pending hashes not currently in flight
          const batch = [];
          for (const r of shardRows) {
            if (!translations.has(r.hash) && !inFlightHashes.has(r.hash)) {
              batch.push(r);
              inFlightHashes.add(r.hash);
              if (batch.length >= batchSize) break;
            }
          }

          if (batch.length === 0) {
            // If other workers still have hashes in flight, wait briefly in case one fails & needs retry
            if (inFlightHashes.size > 0) {
              await new Promise((r) => setTimeout(r, 600));
              continue;
            }
            break;
          }

          const promptText = buildTranslationPrompt(batch);
          let usedModel = getActiveModel();

          try {
            // Zero-waste auto-recovery (worker 1 only): every 3m try upgrading back to a top model that was 503
            let res = null;
            const betterCand = workerId === 1 ? pickHigherModelToRecheck() : null;
            if (betterCand) {
              lastUpgradeCheckMs = Date.now();
              logLine(`${tag} Checking if top model ${betterCand.id} recovered from high demand...`);
              try {
                res = await callProviderLLM(promptText, betterCand.id);
                usedModel = betterCand.id;
                overloadedModels.delete(betterCand.id);
                $("model-select").value = betterCand.id;
                localStorage.setItem(`g6he_model_${currentProvider}`, betterCand.id);
                detectedTierText = "🏆 חזר אוטומטית למודל האיכותי והמהיר ביותר!";
                detectedTierKind = "paid";
                updateActiveModelBar();
                logLine(`RECOVERED: ${betterCand.id} is fast & available again — upgraded automatically!`);
              } catch (upErr) {
                const upKind = upErr?.kind || "other";
                if (upKind === "quota_exhausted" || upKind === "auth") {
                  quotaExhaustedModels.add(betterCand.id);
                } else {
                  overloadedModels.set(betterCand.id, Date.now());
                }
                logLine(`${betterCand.id} still busy (${upKind}) — continuing immediately on ${getActiveModel()} (re-check in 3m).`);
              }
            }

            if (!res) {
              usedModel = getActiveModel();
              logLine(`${tag} Sending batch of ${batch.length} lines via ${currentProvider}/${usedModel}...`);
              res = await callProviderLLM(promptText, usedModel);
            }
            consecutive429 = 0;
            consecutive503 = 0;
            totalTokensUsed += res.tokens || 0;

            const parsed = parseJsonArrayRobust(res.text);
            const batchMap = new Map(batch.map((r) => [r.hash, r]));
            let accepted = 0;

            for (const item of parsed) {
              const h = String(item?.h || item?.hash || "").trim().toLowerCase();
              const he = String(item?.he || item?.hebrew || "").trim();
              const orig = batchMap.get(h);
              if (!orig) continue;
              const qa = validateLineQA(orig.text, he);
              if (qa.ok) {
                translations.set(h, he);
                accepted++;
                linesTranslatedThisSession++;
              }
            }

            const missingOrFailed = batch.filter((r) => !translations.has(r.hash));
            if (missingOrFailed.length > 0 && missingOrFailed.length <= 15 && running && !paused) {
              retryCount += missingOrFailed.length;
              logLine(`${tag} Auto-retrying ${missingOrFailed.length} missing/tag-mismatch line(s)...`);
              try {
                const retryRes = await callProviderLLM(buildTranslationPrompt(missingOrFailed));
                totalTokensUsed += retryRes.tokens || 0;
                const retryParsed = parseJsonArrayRobust(retryRes.text);
                const rMap = new Map(missingOrFailed.map((r) => [r.hash, r]));
                for (const item of retryParsed) {
                  const h = String(item?.h || item?.hash || "").trim().toLowerCase();
                  const he = String(item?.he || item?.hebrew || "").trim();
                  const orig = rMap.get(h);
                  if (orig && validateLineQA(orig.text, he).ok) {
                    translations.set(h, he);
                    accepted++;
                    linesTranslatedThisSession++;
                  }
                }
              } catch (re) {
                logLine(`${tag} Retry pass skipped: ${re.message || re}`);
              }
            }

            saveLocalProgress();
            updateRunMetrics();
            renderPreviewRows();
            $("m-state").textContent = `מתרגם ${selectedShard.id} (${effectiveConcurrency}x)...`;
            logLine(`${tag} Batch saved: +${accepted}/${batch.length} valid lines (tokens=${res.tokens}).`);

            await new Promise((r) => setTimeout(r, effectiveConcurrency > 1 ? 500 : 1000));
          } catch (err) {
            if (!running || paused) break;
            const kind = err?.kind || "other";
            const msg = err?.message || String(err);

            if (kind === "rate_limit") {
              // Debounce parallel 429 waves: if a sibling worker JUST handled this same RPM burst, wait with it instead of cascading!
              const now429 = Date.now();
              if (now429 - last429HandledMs < 3500) {
                await waitSharedCooldown();
                continue;
              }
              last429HandledMs = now429;
              // Adaptive safety: smoothly reduce concurrency if hitting 429 RPM!
              if (effectiveConcurrency > 1) {
                effectiveConcurrency =
                  effectiveConcurrency > 5
                    ? Math.max(1, Math.floor(effectiveConcurrency * 0.7))
                    : effectiveConcurrency - 1;
                logLine(`${tag} 429 Rate Limit — stepping down parallel workers to ${effectiveConcurrency}x automatically!`);
                pauseUntilMs = Math.max(pauseUntilMs, now429 + 8000);
                retryCount++;
                updateRunMetrics();
                await waitSharedCooldown();
                continue;
              }
              consecutive429++;
              if (consecutive429 >= 3) {
                if (running) {
                  quotaStopped = true;
                  running = false;
                  $("m-state").textContent = "מכסה נגמרה 🟠";
                  showBanner(
                    "quota-banner",
                    `⚠️ <strong>נעצר עקב מגבלת מכסת Tokens של ${currentProvider.toUpperCase()}!</strong><br>` +
                      `השלמת היום <b>${completedShardsThisSession}</b> בלוקים מלאים + <strong>${translations.size}/${shardRows.length}</strong> שורות (<code>PARTIAL</code>) בבלוק <strong>${selectedShard.id}</strong>.<br>` +
                      `☁️ מעלה אוטומטית את השורות החלקיות ל-Google Drive — אף שורה לא אבדה!`
                  );
                  logLine(`QUOTA LIMIT REACHED (3x 429). Clean PARTIAL stop at ${selectedShard.id} (${translations.size}/${shardRows.length}).`);
                  if (DRIVE_RELAY_URL && translations.size > 0) {
                    await autoUploadToDrive(buildSubmissionPayload());
                  }
                }
                break;
              }
              const waitSec = consecutive429 === 1 ? 25 : 55;
              retryCount++;
              updateRunMetrics();
              logLine(`${tag} Rate limit (429 #${consecutive429}): waiting ${waitSec}s before auto-resume...`);
              pauseUntilMs = Math.max(pauseUntilMs, now429 + waitSec * 1000);
              await waitSharedCooldown();
              continue;
            }

            if (kind === "overloaded") {
              consecutive503++;
              retryCount++;
              updateRunMetrics();
              // Only switch once if another worker hasn't already switched away from `usedModel`
              if (getActiveModel() === usedModel) {
                overloadedModels.set(usedModel, Date.now());
                lastUpgradeCheckMs = Date.now();
                const fallback = pickNextHealthyModel(usedModel);
                if (fallback) {
                  consecutive503 = 0;
                  $("model-select").value = fallback.id;
                  localStorage.setItem(`g6he_model_${currentProvider}`, fallback.id);
                  detectedTierText = "⚡ מודל גיבוי מהיר (יבדוק חזרה לטוב ביותר עוד 3 דק')";
                  detectedTierKind = "free";
                  updateActiveModelBar();
                  logLine(`Busy/slow (${msg.slice(0, 60)}) on ${usedModel} — switching immediately to ${fallback.id} (will auto-recheck in 3m)!`);
                  await new Promise((r) => setTimeout(r, 800));
                  continue;
                }
                logLine(`All models currently busy (${consecutive503}) — waiting 8s before retry...`);
                pauseUntilMs = Math.max(pauseUntilMs, Date.now() + 8000);
                await waitSharedCooldown();
              }
              continue;
            }

            if (kind === "quota_exhausted") {
              if (getActiveModel() === usedModel) {
                quotaExhaustedModels.add(usedModel);
                const fallback = pickNextHealthyModel(usedModel);
                if (fallback) {
                  consecutive503 = 0;
                  $("model-select").value = fallback.id;
                  localStorage.setItem(`g6he_model_${currentProvider}`, fallback.id);
                  detectedTierText = "⚡ עבר אוטומטית למודל המשך פנוי";
                  detectedTierKind = "free";
                  updateActiveModelBar();
                  logLine(`Quota hit on ${usedModel} — automatically switching to ${fallback.id} to continue seamlessly!`);
                  await new Promise((r) => setTimeout(r, 800));
                  continue;
                }
                if (running) {
                  quotaStopped = true;
                  running = false;
                  $("m-state").textContent = "מכסה נגמרה 🟠";
                  showBanner(
                    "quota-banner",
                    `⚠️ <strong>נגמרה מכסת הטוקנים / הקרדיט של המפתח (${escapeHtml(msg)})!</strong><br>` +
                      `השלמת היום <b>${completedShardsThisSession}</b> בלוקים מלאים + <strong>${translations.size}/${shardRows.length}</strong> שורות (<code>PARTIAL</code>) בבלוק <strong>${selectedShard.id}</strong>.<br>` +
                      `☁️ מעלה אוטומטית ל-Google Drive — והמתנדב הבא יקבל רק את ${shardRows.length - translations.size} השורות שנותרו!`
                  );
                  logLine(`QUOTA EXHAUSTED: ${msg} — saved PARTIAL ${selectedShard.id} (${translations.size}/${shardRows.length}).`);
                  if (DRIVE_RELAY_URL && translations.size > 0) {
                    await autoUploadToDrive(buildSubmissionPayload());
                  }
                }
                break;
              }
              // Another worker already switched to a healthy model — retry immediately on the new model!
              continue;
            }

            if (kind === "auth") {
              if (running) {
                running = false;
                $("m-state").textContent = "שגיאת מפתח ❌";
                showBanner("err-banner", `❌ <strong>שגיאת מפתח API:</strong> ${escapeHtml(msg)}`);
                logLine(`AUTH ERROR: ${msg}`);
              }
              break;
            }

            if (!navigator.onLine || /failed to fetch|networkerror|load failed/i.test(msg)) {
              const backOnline = await waitForInternetReconnect();
              if (!backOnline) break;
              continue;
            }

            retryCount++;
            logLine(`${tag} Transient error (${msg}); retrying in 5s...`);
            await new Promise((r) => setTimeout(r, 5000));
          } finally {
            for (const r of batch) inFlightHashes.delete(r.hash);
          }
        }
      }

      const workers = [];
      for (let w = 1; w <= effectiveConcurrency; w++) {
        workers.push(runWorker(w));
      }
      await Promise.all(workers);

      if (running && !paused && shardRows.length > 0 && shardRows.every((r) => translations.has(r.hash))) {
        shardFinishedCleanly = true;
        completedShardsThisSession++;
        skippedInSession.add(selectedShard.id);
        logLine(`COMPLETE: ${selectedShard.id} (${translations.size}/${shardRows.length} lines).`);
        // Run 1 fast end-of-block AI Quality Audit + Auto-Polish on the volunteer's own key BEFORE upload!
        await runEndOfBlockQualityAudit();
        if (DRIVE_RELAY_URL && translations.size > 0) {
          await autoUploadToDrive(buildSubmissionPayload());
        } else if ($("chk-auto-next").checked && translations.size > 0) {
          const p = buildSubmissionPayload();
          if (p) {
            const blob = new Blob([p.content], { type: "text/tab-separated-values;charset=utf-8" });
            const a = document.createElement("a");
            a.href = URL.createObjectURL(blob);
            a.download = p.filename;
            a.click();
            URL.revokeObjectURL(a.href);
            logLine(`Auto-downloaded ${p.filename} before moving to next shard.`);
          }
        }
      }

      if (shardFinishedCleanly && running && !paused && $("chk-auto-next").checked) {
        logLine(`Marathon Mode: advancing automatically to next free shard (done so far: ${completedShardsThisSession})...`);
        const nextSh = await pickNextFreeShard();
        if (!nextSh) {
          running = false;
          $("m-state").textContent = "הכול הושלם 🎉";
          showBanner(
            "done-banner",
            `🎉 <strong>מדהים! הושלמו ${completedShardsThisSession} בלוקים ואין יותר בלוקים פנויים!</strong> תודה ענקית!`
          );
          break;
        }
        await selectShardById(nextSh.id);
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }

      if (shardFinishedCleanly) {
        running = false;
        $("m-state").textContent = "הושלם ✅";
        showBanner(
          "done-banner",
          `🎉 <strong>כל הכבוד! בלוק ${selectedShard.id} הושלם ב-100% (${translations.size}/${shardRows.length} שורות)!</strong><br>` +
            (DRIVE_RELAY_URL
              ? "☁️ התוצאה הועלתה אוטומטית ל-Google Drive!"
              : "עבור עכשיו לשלב 4 למטה להורדה או העלאה ישירה ל-GitHub.")
        );
      }
      break;
    }

    if (paused && !quotaStopped) {
      $("m-state").textContent = "מושהה ⏸";
      logLine(`Paused cleanly at ${selectedShard?.id} (${translations.size}/${shardRows.length} lines).`);
      // Auto-checkpoint PARTIAL to Google Drive on Pause so 0 lines are lost AND the lock releases immediately!
      if (DRIVE_RELAY_URL && selectedShard && translations.size > lastUploadedCount) {
        logLine(`Auto-saving PARTIAL checkpoint (${translations.size}/${shardRows.length}) to Drive & releasing lock...`);
        await autoUploadToDrive(buildSubmissionPayload());
      }
    }
    $("btn-start").disabled = false;
    $("btn-pause").disabled = true;
    updateRunMetrics();
  }

  // ---- Build Submission TSV (Explicit COMPLETE vs PARTIAL header!) ----
  function buildSubmissionPayload() {
    if (!selectedShard) return null;
    const total = shardRows.length;
    const done = translations.size;
    const isComplete = done >= total && total > 0;
    const contrib = ($("contributor-name").value.trim() || "community").replace(/[\r\n\t]/g, " ");
    const statusStr = isComplete ? "COMPLETE" : "PARTIAL";

    const header = [
      `# shard=${selectedShard.id}`,
      `# code=${selectedShard.code}`,
      `# status=${statusStr}`,
      `# translated=${done}/${total}`,
      `# provider=${currentProvider}/${getActiveModel()}`,
      `# contributor=${contrib}`,
      ...(lastBlockQA
        ? [
            `# qa_score=${lastBlockQA.score !== null ? lastBlockQA.score.toFixed(1) : "unverified"}`,
            `# qa_verdict=${lastBlockQA.verdict || "PASS"}`,
            ...(lastBlockQA.summary ? [`# qa_summary=${lastBlockQA.summary}`] : []),
          ]
        : []),
      `# timestamp=${new Date().toISOString()}`,
      "hash\thebrew",
    ];
    const body = [];
    for (const r of shardRows) {
      const he = translations.get(r.hash);
      if (he) {
        body.push(`${r.hash}\t${he.replace(/[\r\n\t]+/g, " ")}`);
      }
    }
    const safeContrib = contrib.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 18) || "vol";
    const filename = isComplete
      ? `${selectedShard.id}_he.tsv`
      : `${selectedShard.id}_partial_${done}of${total}_${safeContrib}_he.tsv`;

    return {
      filename,
      statusStr,
      done,
      total,
      contrib,
      content: header.concat(body).join("\n") + "\n",
    };
  }

  // ---- Event Listeners ----
  function bindEvents() {
    document.querySelectorAll(".prov-btn").forEach((btn) => {
      btn.addEventListener("click", () => setupProviderUI(btn.dataset.provider));
    });

    $("api-key").addEventListener("input", () => {
      localStorage.setItem(`g6he_key_${currentProvider}`, $("api-key").value.trim());
      lastProbedKeySig = "";
      userManualModelOverride = false;
      updateActiveModelBar();
    });
    $("model-select")?.addEventListener("change", () => {
      localStorage.setItem(`g6he_model_${currentProvider}`, $("model-select").value);
      userManualModelOverride = true;
      detectedTierText = "בחירה ידנית (מתקדם)";
      detectedTierKind = "";
      updateActiveModelBar();
    });
    $("custom-url").addEventListener("input", () => {
      localStorage.setItem("g6he_custom_url", $("custom-url").value.trim());
    });
    $("custom-model").addEventListener("input", () => {
      localStorage.setItem("g6he_custom_model", $("custom-model").value.trim());
      updateActiveModelBar();
    });
    $("contributor-name").value = localStorage.getItem("g6he_contrib") || "";
    $("contributor-name").addEventListener("input", () => {
      localStorage.setItem("g6he_contrib", $("contributor-name").value.trim());
    });

    $("btn-toggle-key").addEventListener("click", () => {
      const inp = $("api-key");
      inp.type = inp.type === "password" ? "text" : "password";
    });

    $("btn-test-key").addEventListener("click", async () => {
      await autoSelectBestModel($("test-key-status"));
    });

    $("btn-refresh-claims")?.addEventListener("click", async () => {
      await refreshGitHubClaims();
      // Auto-purge stale localStorage progress for any shard already completed by another volunteer
      let purgedLocal = 0;
      for (const sh of manifest.shards || []) {
        if (effectiveShardStatus(sh) === "done" && localStorage.getItem(localStoreKey(sh.id))) {
          localStorage.removeItem(localStoreKey(sh.id));
          purgedLocal++;
        }
      }
      if (purgedLocal > 0) {
        logLine(`Auto-cleaned local browser cache for ${purgedLocal} already-completed shard(s).`);
      }
      renderDashboard();
      renderShardGrid();
    });

    document.querySelectorAll(".filter-pill").forEach((pill) => {
      pill.addEventListener("click", () => {
        currentFilter = pill.dataset.filter;
        document.querySelectorAll(".filter-pill").forEach((p) => p.classList.toggle("active", p === pill));
        renderShardGrid();
      });
    });

    $("shard-search")?.addEventListener("input", renderShardGrid);

    $("shard-grid")?.addEventListener("click", (e) => {
      const chip = e.target.closest(".shard-chip");
      if (chip) selectShardById(chip.dataset.sid);
    });

    const concSel = $("concurrency-select");
    if (concSel) {
      const savedConc = localStorage.getItem("g6he_concurrency");
      if (savedConc && [...concSel.options].some((o) => o.value === savedConc)) concSel.value = savedConc;
      concSel.addEventListener("change", () => {
        localStorage.setItem("g6he_concurrency", concSel.value);
      });
    }

    $("btn-start").addEventListener("click", runTranslationLoop);
    $("btn-pause").addEventListener("click", () => {
      paused = true;
      running = false;
    });
    $("btn-clear-local")?.addEventListener("click", () => {
      if (!selectedShard) return;
      if (!confirm(`למחוק את השמירה המקומית של ${selectedShard.id} מהדפדפן?`)) return;
      translations.clear();
      localStorage.removeItem(localStoreKey(selectedShard.id));
      updateRunMetrics();
      renderPreviewRows();
      logLine(`Cleared local progress for ${selectedShard.id}.`);
    });

    $("btn-upload-drive")?.addEventListener("click", async () => {
      const p = buildSubmissionPayload();
      if (p) await autoUploadToDrive(p);
    });

    $("btn-download")?.addEventListener("click", () => {
      const p = buildSubmissionPayload();
      if (!p) return;
      const blob = new Blob([p.content], { type: "text/tab-separated-values;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = p.filename;
      a.click();
      URL.revokeObjectURL(a.href);
      logLine(`Downloaded ${p.filename} (${p.statusStr}, ${p.done}/${p.total} lines).`);
    });

    // Auto-save PARTIAL & release lock if volunteer abruptly closes the tab / browser
    window.addEventListener("pagehide", () => {
      if (!DRIVE_RELAY_URL || !selectedShard || translations.size <= lastUploadedCount) return;
      const p = buildSubmissionPayload();
      if (!p || p.done <= 0) return;
      try {
        const body = JSON.stringify({
          action: "submit",
          shard: selectedShard.id,
          user: p.contrib,
          status: p.statusStr,
          done: p.done,
          total: p.total,
          content: p.content,
        });
        navigator.sendBeacon(DRIVE_RELAY_URL, new Blob([body], { type: "text/plain;charset=utf-8" }));
        lastUploadedCount = p.done;
      } catch (_) {}
    });
  }

  // ---- Init ----
  async function boot() {
    setupProviderUI(currentProvider);
    bindEvents();
    try {
      const [mResp, gResp] = await Promise.all([
        fetch(`manifest.json?v=${Date.now()}`),
        fetch(`glossary.json?v=${Date.now()}`),
      ]);
      manifest = await mResp.json();
      glossaryText = await gResp.text();
      await refreshGitHubClaims();
      // Auto-purge stale localStorage progress for any shard already completed by another volunteer
      let purgedLocal = 0;
      for (const sh of manifest.shards || []) {
        if (effectiveShardStatus(sh) === "done" && localStorage.getItem(localStoreKey(sh.id))) {
          localStorage.removeItem(localStoreKey(sh.id));
          purgedLocal++;
        }
      }
      if (purgedLocal > 0) {
        logLine(`Auto-cleaned local browser cache for ${purgedLocal} already-completed shard(s).`);
      }
      renderDashboard();
      renderShardGrid();
      logLine(`Loaded manifest: ${manifest.shards.length} Priority-1 Story shards ready.`);
    } catch (e) {
      showBanner("err-banner", `❌ שגיאה בטעינת manifest.json: ${escapeHtml(e.message || e)}`);
    }
  }

  boot();
})();
