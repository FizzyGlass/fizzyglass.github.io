// esptool-js 0.4.3's browser bundle decodes its flasher stub with Node's
// Buffer.from(b64, "base64").toString("binary"), which browsers don't have.
// atob() produces the same binary string, so provide just that much.
if (typeof window.Buffer === "undefined") {
  window.Buffer = {
    from(data, encoding) {
      if (encoding !== "base64") throw new Error(`Buffer shim: unsupported encoding ${encoding}`);
      const bin = atob(data);
      return { toString: () => bin };
    },
  };
}

const app = window.app = {
  firmware: null,          // { name, bytes: Uint8Array }
  port: null,
  busy: false,
  flasherReady: false,     // set by the module script once esptool-js loads
};

const $ = id => document.getElementById(id);

app.log = function (msg, cls = "") {
  const el = $("log");
  const line = document.createElement("span");
  if (cls) line.className = `log-${cls}`;
  line.textContent = msg + "\n";
  el.appendChild(line);
  el.scrollTop = el.scrollHeight;
};

app.logSerial = function (msg, cls = "") {
  const el = $("serialLog");
  const span = document.createElement("span");
  if (cls) span.className = `log-${cls}`;
  span.textContent = msg;
  el.appendChild(span);
  el.scrollTop = el.scrollHeight;
};

app.setStatus = function (cls, text) {
  const el = $("status");
  el.className = cls;
  el.textContent = text;
};

// Idle: the normal label. Busy (flashing): red button, "no" sign and blinking "Do Not Unplug".
const FLASH_IDLE_HTML = "⚡ Flash Firmware";
const FLASH_BUSY_HTML =
  '<img class="noicon" src="./images/DoNotUnplug-icon.png" alt="">' +
  '<span class="warntext">Do Not Unplug!</span>';
app.refreshFlashBtn = function () {
  const btn = $("btnFlash");
  btn.disabled = !(app.flasherReady && app.port && app.firmware) || app.busy;
  $("btnSyncTime").disabled = !(app.flasherReady && app.port) || !!app.busy;
  // Lock the port, baud, offset and option controls until flashing is complete
  $("flashCard").querySelectorAll("button, select, input").forEach(el => {
    if (el !== btn) el.disabled = !!app.busy;
  });
  app.applyAutoTimeRule();
  // ...and so is the firmware choice (board and firmware lists, drop zone, file picker)
  $("firmwareCard").querySelectorAll("button, input, select").forEach(el => { el.disabled = !!app.busy; });
  $("dropzone").classList.toggle("locked", !!app.busy);
  if (app.busy) $("dropzone").classList.remove("dragover");
  if (!!app.busy !== !!btn.classList.contains("flashing")) {
    btn.classList.toggle("flashing", !!app.busy);
    btn.innerHTML = app.busy ? FLASH_BUSY_HTML : FLASH_IDLE_HTML;
  }
};

// "Sync the time after flashing" needs "Reset device after flashing": without a reset the new
// firmware isn't running to receive the time. While reset is off, the sync box is unticked and
// locked; turning reset back on restores what it was before.
let autoTimeWanted = true;          // the user's last choice (changed only by clicking the box)
let autoTimeLocked = false;         // unticked and locked because reset is off
app.applyAutoTimeRule = function () {
  const reset = $("chkReset"), auto = $("chkAutoTime");
  if (!reset || !auto) return;
  if (!reset.checked) {
    auto.checked = false;
    auto.disabled = true;
    autoTimeLocked = true;
  } else {
    if (autoTimeLocked) { auto.checked = autoTimeWanted; autoTimeLocked = false; }
    auto.disabled = !!app.busy;
  }
};
$("chkReset").addEventListener("change", () => app.applyAutoTimeRule());
$("chkAutoTime").addEventListener("change", e => { autoTimeWanted = e.target.checked; });

function setFirmware(name, buffer, offset, syncTime) {
  const bytes = new Uint8Array(buffer);
  if (bytes.length === 0) { app.log(`${name} is empty.`, "err"); return; }
  if (bytes[0] !== 0xE9) {
    app.log(`Warning: ${name} doesn't start with the ESP image magic byte (0xE9).`, "warn");
  }
  // Firmware from the list says whether it takes the clock command; for your own file, go by its name
  app.firmware = { name, bytes, syncTime: syncTime ?? /meshmash/i.test(name) };
  $("fileInfo").style.display = "block";
  $("fileName").textContent = name;
  $("fileSize").textContent = (bytes.length / 1024).toFixed(1) + " KB";
  // The firmware list says where its image goes. A file you pick yourself: merged images contain
  // the bootloader and go at 0x0, app-only images at 0x10000 (left as selected).
  if (offset) $("flashOffset").value = offset;
  else if (/merged/i.test(name) || name === "MathTrainer.bin") $("flashOffset").value = "0x0000";
  app.log(`Loaded ${name} (${(bytes.length / 1024).toFixed(1)} KB)`, "info");
  app.refreshFlashBtn();
}

async function handleFile(file) {
  if (!file) return;
  if (!file.name.toLowerCase().endsWith(".bin")) {
    app.log(`${file.name} is not a .bin file.`, "err");
    return;
  }
  try {
    setFirmware(file.name, await file.arrayBuffer());
    $("firmwareSelect").value = "";                       // the list no longer matches what is loaded
  } catch (err) {
    app.log(`Could not read ${file.name}: ${err.message || err}`, "err");
  }
}

// ── File picker / drag and drop ──────────────────────────────────────────
const dropzone = $("dropzone");
const fileInput = $("fileInput");
dropzone.addEventListener("dragover", e => { e.preventDefault(); if (!app.busy) dropzone.classList.add("dragover"); });
dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
dropzone.addEventListener("drop", e => {
  e.preventDefault();
  dropzone.classList.remove("dragover");
  if (app.busy) return;                  // locked while flashing
  handleFile(e.dataTransfer.files[0]);
});
fileInput.addEventListener("change", e => {
  handleFile(e.target.files[0]);
  e.target.value = "";     // allow re-selecting the same file after a rebuild
});

// ── Board and firmware lists (js/boards.js) ─────────────────────────────
// Choosing a board lists its firmware and loads the first one (the newest) by itself, so the right
// image goes with the board. Nothing is chosen until you pick a board: that way nobody flashes
// another board's image just because it was first in the list.
const boardSelect = $("boardSelect"), firmwareSelect = $("firmwareSelect");
const BOARDS = window.BOARDS || [];
function currentBoard() { return BOARDS.find(b => b.id === boardSelect.value); }
function fillFirmwareList() {
  const board = currentBoard();
  firmwareSelect.innerHTML = "";
  firmwareSelect.add(new Option(board ? "Select firmware…" : "Choose a board first", ""));
  (board ? board.firmware : []).forEach((fw, i) => firmwareSelect.add(new Option(fw.name, String(i))));
}
function clearFirmware() {                                  // nothing loaded: Flash stays disabled
  app.firmware = null;
  $("fileInfo").style.display = "none";
  app.refreshFlashBtn();
}
let firmwareLoadId = 0;                                     // a newer choice makes an older download's result stale
async function loadListedFirmware() {
  const board = currentBoard();
  const fw = board && firmwareSelect.value !== "" ? board.firmware[Number(firmwareSelect.value)] : null;
  if (!fw) return;
  if (location.protocol === "file:") {
    app.log("Firmware from the list only loads when the page is served over http. " +
            "Run serve.sh, or use your own .bin file.", "warn");
    firmwareSelect.value = "";
    return;
  }
  const mine = ++firmwareLoadId;
  try {
    const res = await fetch(fw.file, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = await res.arrayBuffer();
    if (mine !== firmwareLoadId) return;                    // another board or firmware was chosen meanwhile
    setFirmware(fw.file.split("/").pop(), buf, fw.offset, !!fw.syncTime);
  } catch (err) {
    if (mine !== firmwareLoadId) return;
    app.log(`Could not load ${fw.file}: ${err.message || err}. Run ./build.sh first.`, "err");
    firmwareSelect.value = "";
  }
}
if (BOARDS.length === 0) {
  boardSelect.add(new Option("No boards listed", ""));
  $("manualFirmware").open = true;                         // nothing to pick from: show the file chooser
} else {
  boardSelect.add(new Option("Select your board…", ""));
  BOARDS.forEach(b => boardSelect.add(new Option(b.name, b.id)));
}
fillFirmwareList();
boardSelect.addEventListener("change", () => {
  firmwareLoadId++;                                         // drops a download still in progress
  clearFirmware();                                          // the old board's image must not stay loaded
  fillFirmwareList();
  const board = currentBoard();
  if (board && board.firmware.length) {                     // the board's own firmware, the newest first
    firmwareSelect.value = "0";
    loadListedFirmware();
  }
});
firmwareSelect.addEventListener("change", loadListedFirmware);
// ── Environment checks ──────────────────────────────────────────────────
if (!("serial" in navigator)) {
  $("unsupportedBanner").style.display = "block";
}
if (location.protocol === "file:") {
  app.log("This page was opened as a local file (file://). Chrome blocks the flashing " +
          "library in that mode. Run web_flasher/serve.sh and open http://localhost:8080.", "warn");
}
window.addEventListener("load", () => {
  // Module scripts run before the load event, so if esptool-js loaded it
  // has already set flasherReady.
  if (!app.flasherReady) {
    app.log("Flashing library (esptool-bundle.js) failed to load. You can still pick a " +
            "file, but flashing is disabled.", "err");
    app.setStatus("error", "Flasher unavailable");
  } else {
    app.log("Ready. Choose your board (its firmware loads by itself, or use your own .bin file) and select the port.", "muted");
  }
});
