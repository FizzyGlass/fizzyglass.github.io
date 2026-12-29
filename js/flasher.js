import { ESPLoader, Transport } from "./esptool-bundle.js";

const app = window.app;
const $ = id => document.getElementById(id);
let transport = null;
let monitorReader = null;
let monitorActive = false;

const fmtKB = kb => kb >= 1024 && kb % 1024 === 0 ? `${kb / 1024} MB` : `${Math.round(kb).toLocaleString()} KB`;

// How much of the app partition this firmware fills, read from the image itself.
// A merged image carries the partition table at 0x8000 (32-byte entries); the app image
// is the data in the first app partition, padded with 0xFF up to its size.
function describeImage(bytes, offset, chipKB) {
  const lines = [];
  const kb = bytes.length / 1024;
  const end = offset + bytes.length;
  lines.push(`Image: ${fmtKB(kb)} written at 0x${offset.toString(16)}`);
  if (chipKB) lines.push(`Flash chip: ${fmtKB(chipKB)}; ${fmtKB(Math.max(0, chipKB - end / 1024))} lies past the end of this image`);
  if (offset === 0 && bytes.length > 0x8000 + 64) {
    const le32 = o => (bytes[o] | bytes[o + 1] << 8 | bytes[o + 2] << 16 | bytes[o + 3] << 24) >>> 0;
    for (let e = 0x8000; e + 32 <= bytes.length && bytes[e] === 0xAA && bytes[e + 1] === 0x50; e += 32) {
      const type = bytes[e + 2], sub = bytes[e + 3];
      if (type !== 0 || (sub !== 0x00 && sub !== 0x10)) continue;      // factory or ota_0 app partition
      const pOff = le32(e + 4), pSize = le32(e + 8);
      let last = Math.min(pOff + pSize, bytes.length) - 1;
      while (last >= pOff && bytes[last] === 0xFF) last--;
      const used = last - pOff + 1;
      if (used > 0) lines.push(`App firmware: ${fmtKB(used / 1024)} of the ${fmtKB(pSize / 1024)} app partition ` +
                               `(${fmtKB((pSize - used) / 1024)} free)`);
      break;
    }
  }
  return lines;
}

// The pieces of the image to write. A merged image covers the whole chip, including the NVS
// partition where the firmware keeps its settings, pairing keys and so on (as 0xFF, i.e. empty).
// With keepSettings, every NVS partition is left out, and so is the blank tail of the image, so
// what is on the chip there stays. Ranges are 4 KB aligned (the flash erase size).
function imageSegments(bytes, offset, keepSettings) {
  const whole = [{ start: 0, end: bytes.length }];
  if (!keepSettings || offset !== 0 || bytes.length <= 0x8000 + 32) return { segments: whole, skipped: [] };
  const le32 = o => (bytes[o] | bytes[o + 1] << 8 | bytes[o + 2] << 16 | bytes[o + 3] << 24) >>> 0;
  const skip = [];
  for (let e = 0x8000; e + 32 <= bytes.length && bytes[e] === 0xAA && bytes[e + 1] === 0x50; e += 32) {
    if (bytes[e + 2] === 0x01 && bytes[e + 3] === 0x02) {                    // data / nvs
      let name = "";
      for (let k = 12; k < 28 && bytes[e + k]; k++) name += String.fromCharCode(bytes[e + k]);
      skip.push({ start: le32(e + 4), end: le32(e + 4) + le32(e + 8), name });
    }
  }
  if (!skip.length) return { segments: whole, skipped: [] };
  let last = bytes.length - 1;
  while (last > 0 && bytes[last] === 0xFF) last--;
  const dataEnd = Math.min(bytes.length, (Math.floor(last / 0x1000) + 1) * 0x1000);
  skip.sort((a, b) => a.start - b.start);
  const segments = [];
  let pos = 0;
  for (const s of skip) {
    if (s.start > pos) segments.push({ start: pos, end: Math.min(s.start, dataEnd) });
    pos = Math.max(pos, s.end);
  }
  if (pos < dataEnd) segments.push({ start: pos, end: dataEnd });
  return { segments: segments.filter(s => s.end > s.start), skipped: skip };
}

app.describeImage = describeImage;        // exposed for testing
app.imageSegments = imageSegments;

// esptool-js 0.4.x expects image data as a "binary string" (one char per byte)
function toBinaryString(bytes) {
  let s = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return s;
}

async function connectPort() {
  if (!("serial" in navigator)) return;
  try {
    app.port = await navigator.serial.requestPort();
    $("portLabel").textContent = "Port selected ✓";
    $("btnDisconnect").style.display = "";
    app.setStatus("connected", "Port ready");
    app.log("Serial port selected.", "info");
  } catch (err) {
    if (err.name !== "NotFoundError") app.log(`Port error: ${err.message}`, "err");
  }
  app.refreshFlashBtn();
}

async function disconnectPort() {
  if (monitorActive) await stopMonitor();
  app.port = null;
  $("portLabel").textContent = "No port selected";
  $("btnDisconnect").style.display = "none";
  app.setStatus("", "Disconnected");
  app.refreshFlashBtn();
}

async function startFlash() {
  if (!app.port || !app.firmware || app.busy) return;
  if (monitorActive) await stopMonitor();     // the flasher needs the port

  const offset  = parseInt($("flashOffset").value, 16);
  const doErase = $("chkErase").checked;
  const doReset = $("chkReset").checked;
  const verbose = $("chkVerbose").checked;
  const keepSettings = $("chkKeepSettings").checked && !doErase;   // erasing the chip clears them anyway

  // The ESP32-S3's built-in USB-Serial/JTAG (VID 0x303A, PID 0x1001) runs
  // at full USB speed whatever the baud rate is. Changing baud makes
  // esptool-js close and reopen the port, which can time out on this
  // interface, so keep the ROM baud rate there.
  const info = app.port.getInfo();
  const nativeUsb = info.usbVendorId === 0x303A && info.usbProductId === 0x1001;
  const baud = nativeUsb ? 115200 : parseInt($("baudRate").value, 10);
  if (nativeUsb) app.log("ESP32-S3 native USB detected: skipping the baud-rate change.", "muted");

  let flashed = false;
  app.busy = true;
  app.refreshFlashBtn();
  $("progressWrap").style.display = "block";
  $("progressBar").value = 0;
  app.setStatus("flashing", "Flashing…");
  app.log("─".repeat(40), "muted");
  app.log(`Flashing ${app.firmware.name} at 0x${offset.toString(16)}, ${baud} baud` +
          (doErase ? ", erasing first" : ""), "info");

  try {
    transport = new Transport(app.port, false);
    const loader = new ESPLoader({
      transport,
      baudrate: baud,
      romBaudrate: 115200,
      debugLogging: verbose,
      terminal: {
        clean() {},
        writeLine(s) { app.log(s, "muted"); },
        write(s) { app.log(s, "muted"); },
      },
    });

    app.log("Step 1/3: connecting and uploading the flasher stub…", "info");
    const chip = await loader.main();
    app.log(`Connected: ${chip}`, "info");
    let chipKB = null;
    try { chipKB = await loader.getFlashSize(); } catch (_) {}

    // esptool-js allows 120 s for a full-chip erase; a 16 MB chip can take
    // longer than that, which surfaces as "Error: Timeout".
    loader.CHIP_ERASE_TIMEOUT = 300000;

    app.log("Step 2/3: writing flash…", "info");
    const { segments, skipped } = imageSegments(app.firmware.bytes, offset, keepSettings);
    for (const s of skipped)
      app.log(`Keeping the board's saved settings: not writing "${s.name}" at 0x${s.start.toString(16)}–0x${s.end.toString(16)}.`, "info");
    if (doErase && $("chkKeepSettings").checked)
      app.log("Erasing the whole chip also clears the board's saved settings.", "warn");
    const totalBytes = segments.reduce((n, s) => n + (s.end - s.start), 0);
    const doneBefore = segments.map((_, i) => segments.slice(0, i).reduce((n, s) => n + (s.end - s.start), 0));
    await loader.writeFlash({
      fileArray: segments.map(s => ({ data: toBinaryString(app.firmware.bytes.subarray(s.start, s.end)), address: offset + s.start })),
      flashSize: "keep",
      flashMode: "keep",
      flashFreq: "keep",
      eraseAll: doErase,
      compress: true,
      reportProgress(i, written, total) {                 // per piece: turn it into progress over all of them
        const segLen = segments[i].end - segments[i].start;
        const done = doneBefore[i] + (total ? written / total : 1) * segLen;
        const pct = Math.round((done / totalBytes) * 100);
        $("progressBar").value = pct;
        $("progressLabel").textContent =
          `${pct}%  (${(done / 1024).toFixed(0)} / ${(totalBytes / 1024).toFixed(0)} KB)`;
      },
      calculateMD5Hash: img => CryptoJS.MD5(CryptoJS.enc.Latin1.parse(img)).toString(),
    });
    app.log("Write complete and verified.", "info");
    for (const line of describeImage(app.firmware.bytes, offset, chipKB)) app.log(line, "info");

    if (doReset) {
      app.log("Step 3/3: resetting the board…", "info");
      await loader.hardReset();
      app.log("Device reset.", "info");
    }
    $("progressBar").value = 100;
    $("progressLabel").textContent = "Done";
    app.setStatus("success", "Flash successful ✓");
    flashed = true;
  } catch (err) {
    app.log(`Error: ${err.message || err}`, "err");
    app.log("If the port is busy, close the Arduino IDE Serial Monitor. If the chip " +
            "won't connect, hold BOOT, tap RST, release BOOT and try again.", "warn");
    app.setStatus("error", "Flash failed");
    console.error(err);
  } finally {
    try { if (transport) await transport.disconnect(); } catch (_) {}
    transport = null;
  }
  // MeshMash keeps its clock only while powered, and flashing restarts it: set it again
  if (flashed && doReset && app.firmware.syncTime && $("chkAutoTime").checked) {
    app.log("Setting the board's clock once it has restarted…", "muted");
    await syncTime({ auto: true });
  }
  app.busy = false;
  app.refreshFlashBtn();
}

// ── Serial monitor ──────────────────────────────────────────────────────
async function toggleMonitor() {
  if (monitorActive) await stopMonitor();
  else await startMonitor();
}

async function startMonitor() {
  if (!app.port) { app.logSerial("Select a port first.\n", "warn"); return; }
  if (app.busy)  { app.logSerial("Wait for flashing to finish.\n", "warn"); return; }
  const baud = parseInt($("monitorBaud").value, 10);
  try {
    await app.port.open({ baudRate: baud });
    monitorActive = true;
    $("btnMonitorStart").textContent = "⏹ Close Monitor";
    app.logSerial(`Monitor opened at ${baud} baud.\n`, "info");
    monitorReader = app.port.readable.getReader();
    readLoop();
  } catch (err) {
    app.logSerial(`Error: ${err.message}\n`, "err");
  }
}

async function stopMonitor() {
  monitorActive = false;
  try {
    if (monitorReader) { await monitorReader.cancel(); monitorReader.releaseLock(); }
    monitorReader = null;
    await app.port.close();
  } catch (_) {}
  $("btnMonitorStart").textContent = "▶ Open Monitor";
  app.logSerial("Monitor closed.\n", "muted");
}

async function readLoop() {
  const decoder = new TextDecoder();
  while (monitorActive && monitorReader) {
    try {
      const { value, done } = await monitorReader.read();
      if (done) break;
      app.logSerial(decoder.decode(value));
    } catch (_) { break; }
  }
}

async function sendSerial() {
  if (!monitorActive || !app.port.writable) return;
  const writer = app.port.writable.getWriter();
  await writer.write(new TextEncoder().encode($("serialInput").value + "\n"));
  writer.releaseLock();
  $("serialInput").value = "";
}

function serialEnter(e) { if (e.key === "Enter") sendSerial(); }
function clearMonitor() { $("serialLog").textContent = ""; }

// ── Board clock ─────────────────────────────────────────────────────────
// Sends "TIME <unix seconds> <minutes east of UTC>" over USB serial. The board answers
// "TIME OK hh:mm" and shows that time in the status bar.
// auto: called right after flashing. The board is still restarting, so the port may need a few
// tries to open and the board longer to answer.
async function syncTime({ auto = false } = {}) {
  if (!app.port || (app.busy && !auto)) return;
  const timeoutMs = auto ? 25000 : 12000;
  const status = $("clockStatus");
  const btn = $("btnSyncTime");
  const now = new Date();
  const offsetMin = -now.getTimezoneOffset();
  const makeCmd = () => new TextEncoder().encode(`TIME ${Math.floor(Date.now() / 1000)} ${offsetMin}\n`);   // fresh each send
  const sign = offsetMin >= 0 ? "+" : "-";
  const zone = `UTC${sign}${String(Math.floor(Math.abs(offsetMin) / 60)).padStart(2, "0")}:${String(Math.abs(offsetMin) % 60).padStart(2, "0")}`;
  btn.disabled = true;
  status.textContent = `Sending the time (up to ${timeoutMs / 1000} s)…`;
  try {
    if (monitorActive && !auto) {
      // The monitor already has the port open: send through it and look for the reply in its log.
      const writer = app.port.writable.getWriter();
      await writer.write(makeCmd());
      writer.releaseLock();
      status.textContent = `Time sent (${zone}). The board's reply appears in the Serial Monitor.`;
      app.log(`Time sent to the board (${zone}).`, "info");
      return;
    }
    // Don't touch DTR/RTS: setting them low makes the ESP32-S3's USB serial reset the board,
    // and a command sent during the restart is lost. Opening with the defaults doesn't reset it.
    for (let tries = 0; ; tries++) {
      try { await app.port.open({ baudRate: 115200 }); break; }
      catch (err) {
        // After a reset the board's USB port drops out for a moment; wait for it to come back
        if (!auto || tries >= 20) throw err;
        await new Promise(r => setTimeout(r, 500));
      }
    }
    const writer = app.port.writable.getWriter();
    const reader = app.port.readable.getReader();
    let reply = null;
    // Send the time again every 700 ms until the board answers, so it still works if the
    // board is busy starting up. Give up after timeoutMs.
    const resend = setInterval(() => writer.write(makeCmd()).catch(() => {}), 700);
    const giveUp = setTimeout(() => reader.cancel().catch(() => {}), timeoutMs);
    try {
      await writer.write(makeCmd());
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const m = buf.match(/TIME (OK [^\r\n]*|ERR)/);
        if (m) { reply = m[1]; break; }
      }
    } finally {
      clearInterval(resend);
      clearTimeout(giveUp);
      try { await reader.cancel().catch(() => {}); reader.releaseLock(); } catch (_) {}
      try { writer.releaseLock(); } catch (_) {}
      try { await app.port.close(); } catch (_) {}
    }
    if (reply && reply.startsWith("OK")) {
      const shown = reply.slice(3);
      status.textContent = `Clock set: the board shows ${shown} (${zone}).`;
      app.log(`Board clock set to ${shown} (${zone}).`, "info");
    } else if (reply) {
      status.textContent = "The board rejected the time.";
      app.log("The board rejected the time command.", "err");
    } else {
      status.textContent = "No reply. Is MeshMash running on the board? Other firmware ignores this command.";
      app.log("No reply to the time command. Only MeshMash firmware supports it.", "warn");
    }
  } catch (err) {
    status.textContent = `Couldn't send the time: ${err.message || err}`;
    app.log(`Sync time error: ${err.message || err}`, "err");
  } finally {
    app.refreshFlashBtn();
  }
}
// Expose to the inline onclick handlers in the HTML
Object.assign(window, {
  connectPort, disconnectPort, startFlash,
  toggleMonitor, sendSerial, serialEnter, clearMonitor, syncTime,
});

app.flasherReady = true;
app.refreshFlashBtn();
