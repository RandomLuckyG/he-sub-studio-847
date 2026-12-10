/**
 * Google Apps Script — Auto-Upload to Google Drive + Real-Time Anti-Collision Lock Relay
 *
 * Setup (60 seconds, 100% FREE):
 * 1. Go to https://script.google.com -> "New Project"
 * 2. Paste this entire file into Code.gs and Save (Ctrl+S).
 * 3. Click "Deploy" -> "New deployment" -> Type: "Web app"
 *    - Description: Hebrew RTL Auto-Upload Relay
 *    - Execute as: Me
 *    - Who has access: Anyone
 * 4. Click "Deploy", authorize Google Drive access, and copy the Web App URL:
 *    https://script.google.com/macros/s/...../exec
 * 5. Send that URL so we embed it in `docs/app.js` (RELAY_URL).
 *
 * All volunteer TSV files (COMPLETE and PARTIAL) will appear automatically inside
 * your Google Drive folder: `GTA6_Hebrew_Submissions`!
 */

const DRIVE_FOLDER_NAME = "GTA6_Hebrew_Submissions";
const CLAIM_TTL_MS = 20 * 60 * 1000;     // 20 minutes (fast auto-unlock)
const MAX_UPLOAD_BYTES = 512 * 1024;     // 512 KB anti-spam cap

function getOrCreateFolder_() {
  const it = DriveApp.getFoldersByName(DRIVE_FOLDER_NAME);
  if (it.hasNext()) return it.next();
  return DriveApp.createFolder(DRIVE_FOLDER_NAME);
}

function loadState_() {
  const props = PropertiesService.getScriptProperties();
  const raw = props.getProperty("RELAY_STATE_V1");
  let st = { claims: {}, submitted: {}, leaderboard: {} };
  if (raw) {
    try { st = JSON.parse(raw); } catch (_) {}
  }
  st.claims = st.claims || {};
  st.submitted = st.submitted || {};
  st.leaderboard = st.leaderboard || {};

  // Purge expired claims (> 2 hours)
  const now = Date.now();
  for (const sid of Object.keys(st.claims)) {
    if (!st.claims[sid] || now - (st.claims[sid].ts || 0) > CLAIM_TTL_MS) {
      delete st.claims[sid];
    }
  }
  return st;
}

function saveState_(st) {
  PropertiesService.getScriptProperties().setProperty("RELAY_STATE_V1", JSON.stringify(st));
}

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function doGet(e) {
  const st = loadState_();
  return jsonOut_({
    ok: true,
    claims: st.claims,
    submitted: st.submitted,
    leaderboard: st.leaderboard,
    server_time: Date.now(),
  });
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
    const rawBody = (e && e.postData && e.postData.contents) ? e.postData.contents : "";
    if (!rawBody || rawBody.length > MAX_UPLOAD_BYTES) {
      return jsonOut_({ ok: false, error: "Invalid or oversized payload" });
    }

    const body = JSON.parse(rawBody);
    const action = String(body.action || "");
    const shard = String(body.shard || "").toUpperCase();
    const user = String(body.user || "מתנדב").replace(/[\r\n\t<>]/g, "").slice(0, 32) || "מתנדב";

    if (!/^S\d{3}$/.test(shard)) {
      return jsonOut_({ ok: false, error: "Invalid shard ID" });
    }

    const st = loadState_();

    // ---- Action 1: Claim / Lock a shard for 2 hours ----
    if (action === "claim") {
      if (st.submitted[shard] && st.submitted[shard].status === "COMPLETE") {
        return jsonOut_({ ok: false, error: "already_complete", submitted: st.submitted[shard] });
      }
      if (st.claims[shard] && st.claims[shard].user !== user) {
        return jsonOut_({ ok: false, error: "already_claimed", claimed_by: st.claims[shard].user });
      }
      st.claims[shard] = { user: user, ts: Date.now() };
      saveState_(st);
      return jsonOut_({ ok: true, shard: shard, claimed_by: user });
    }

    // ---- Action 1b: Explicitly release own lock ----
    if (action === "release") {
      if (st.claims[shard] && String(st.claims[shard].user || "").toLowerCase() === user.toLowerCase()) {
        delete st.claims[shard];
        saveState_(st);
      }
      return jsonOut_({ ok: true, shard: shard, released: true });
    }

    // ---- Action 2: Submit COMPLETE or PARTIAL TSV directly into Google Drive ----
    if (action === "submit") {
      const content = String(body.content || "");
      const done = parseInt(body.done, 10) || 0;
      const total = parseInt(body.total, 10) || 0;
      const statusStr = String(body.status || "PARTIAL").toUpperCase() === "COMPLETE" ? "COMPLETE" : "PARTIAL";

      // Anti-troll / sanity checks
      if (done <= 0 || content.indexOf("hash\thebrew") < 0 || !/[\u0590-\u05FF]/.test(content)) {
        return jsonOut_({ ok: false, error: "Validation failed: missing TSV header or Hebrew text" });
      }

      const safeUser = user.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 18) || "vol";
      const tsTag = Utilities.formatDate(new Date(), "UTC", "yyyyMMdd_HHmmss");
      const filename = statusStr === "COMPLETE"
        ? `${shard}_he.tsv`
        : `${shard}_partial_${done}of${total}_${safeUser}_${tsTag}_he.tsv`;

      const folder = getOrCreateFolder_();
      const file = folder.createFile(filename, content, MimeType.PLAIN_TEXT);

      // Release claim lock & record status so next volunteer sees updated state immediately
      delete st.claims[shard];
      const prev = st.submitted[shard] || { done: 0, total: total, status: "PARTIAL" };
      const mergedDone = Math.min(total || done, Math.max(prev.done || 0, done));
      st.submitted[shard] = {
        status: (statusStr === "COMPLETE" || (total > 0 && mergedDone >= total)) ? "COMPLETE" : "PARTIAL",
        done: mergedDone,
        total: total,
        last_user: user,
        file: filename,
        ts: Date.now(),
      };
      st.leaderboard[user] = (st.leaderboard[user] || 0) + done;
      saveState_(st);

      return jsonOut_({
        ok: true,
        saved_file: filename,
        drive_file_id: file.getId(),
        status: st.submitted[shard].status,
        done: done,
        total: total,
      });
    }

    return jsonOut_({ ok: false, error: "Unknown action" });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err) });
  } finally {
    try { lock.releaseLock(); } catch (_) {}
  }
}
