import { DEVICES } from "./devices.js";

const ESPTOOL_URL = "https://unpkg.com/esptool-js@0.8.0/bundle.js";
const FIRMWARE_BASE = new URL("firmware/", import.meta.url);
const BOOTLOADER_OFFSETS = {
  ESP32: 0x1000,
  "ESP32-S2": 0x1000,
  "ESP32-S3": 0x0,
};
const IMAGE_MAGIC = 0xe9;

const els = {
  grid: document.getElementById("device-grid"),
  filter: document.getElementById("device-filter"),
  emptyFilter: document.getElementById("empty-filter"),
  browserWarning: document.getElementById("browser-warning"),
  selected: document.getElementById("selected-device"),
  eraseFirst: document.getElementById("erase-first"),
  flashButton: document.getElementById("flash-button"),
  eraseButton: document.getElementById("erase-button"),
  progress: document.getElementById("progress"),
  progressFill: document.getElementById("progress-fill"),
  status: document.getElementById("status-text"),
  logBox: document.getElementById("log-box"),
  log: document.getElementById("log"),
};

const canFlash = "serial" in navigator && window.isSecureContext;

let selected = null;
let busy = false;
let logText = "";
let esptoolModule = null;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const terminal = {
  clean() {
    logText = "";
    els.log.textContent = "";
  },
  writeLine(line) {
    appendLog(`${line}\n`);
  },
  write(text) {
    appendLog(text);
  },
};

function appendLog(text) {
  logText += text;
  if (logText.length > 20000) {
    logText = logText.slice(-16000);
  }
  els.log.textContent = logText;
  els.log.scrollTop = els.log.scrollHeight;
}

function clearLog() {
  logText = "";
  els.log.textContent = "";
}

function setStatus(text, kind = "") {
  els.status.textContent = text;
  els.status.className = kind ? `status-text ${kind}` : "status-text";
}

function setProgress(percent) {
  els.progressFill.classList.remove("indeterminate");
  els.progressFill.style.width = `${Math.max(0, Math.min(100, percent))}%`;
}

function setIndeterminate() {
  els.progressFill.classList.remove("done", "error");
  els.progressFill.style.width = "";
  els.progressFill.classList.add("indeterminate");
}

function setupSupport() {
  if (canFlash) {
    return;
  }
  els.browserWarning.hidden = false;
  els.browserWarning.textContent = window.isSecureContext
    ? "Your browser does not support Web Serial. Use Google Chrome or Microsoft Edge on desktop or Android (Firefox, Safari and iOS are not supported)."
    : "This page must be opened over HTTPS or from localhost to use Web Serial.";
}

function renderDevices() {
  els.grid.replaceChildren();
  for (const device of DEVICES) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "device-card";
    card.dataset.id = device.id;
    card.dataset.search = [device.name, device.vendor, device.chip, device.id].join(" ").toLowerCase();
    card.setAttribute("aria-pressed", "false");

    const imageWrap = document.createElement("span");
    imageWrap.className = "device-image";
    const image = document.createElement("img");
    image.src = device.image;
    image.alt = "";
    image.loading = "lazy";
    image.addEventListener("error", () => {
      image.style.visibility = "hidden";
    });
    imageWrap.append(image);

    const name = document.createElement("span");
    name.className = "device-name";
    name.textContent = device.name;

    const meta = document.createElement("span");
    meta.className = "device-meta";
    meta.textContent = [device.vendor, device.chip].filter(Boolean).join(" · ");

    card.append(imageWrap, name, meta);
    card.addEventListener("click", () => selectDevice(device));
    els.grid.append(card);
  }
}

function applyFilter() {
  const query = els.filter.value.trim().toLowerCase();
  let visible = 0;
  for (const card of els.grid.children) {
    const show = !query || card.dataset.search.includes(query);
    card.hidden = !show;
    if (show) {
      visible += 1;
    }
  }
  els.emptyFilter.hidden = visible > 0;
}

function selectDevice(device) {
  if (busy) {
    return;
  }
  selected = device;
  for (const card of els.grid.children) {
    const active = card.dataset.id === device.id;
    card.classList.toggle("selected", active);
    card.setAttribute("aria-pressed", String(active));
  }
  renderSelected();
  if (window.matchMedia("(max-width: 900px)").matches) {
    els.selected.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}

function renderSelected() {
  els.selected.replaceChildren();

  if (!selected) {
    const placeholder = document.createElement("p");
    placeholder.className = "muted";
    placeholder.textContent = "Select a board to get started.";
    els.selected.append(placeholder);
    updateButtons();
    return;
  }

  const info = document.createElement("div");
  info.className = "selected-info";

  const image = document.createElement("img");
  image.src = selected.image;
  image.alt = selected.name;

  const text = document.createElement("div");
  const title = document.createElement("h3");
  title.textContent = selected.name;
  const vendor = document.createElement("p");
  vendor.className = "muted";
  vendor.textContent = selected.vendor;
  text.append(title, vendor);
  info.append(image, text);

  const specs = document.createElement("ul");
  specs.className = "specs";
  const addSpec = (label, value) => {
    if (!value) {
      return;
    }
    const item = document.createElement("li");
    const labelEl = document.createElement("span");
    labelEl.textContent = label;
    const valueEl = document.createElement("strong");
    valueEl.textContent = value;
    item.append(labelEl, valueEl);
    specs.append(item);
  };
  addSpec("Chip", selected.chip);
  addSpec("Flash", selected.flash);
  addSpec("PSRAM", selected.psram);
  addSpec("Camera", selected.camera);
  addSpec("Extras", selected.features);

  els.selected.append(info, specs);

  if (selected.url) {
    const link = document.createElement("a");
    link.className = "device-link";
    link.href = selected.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "Manufacturer / documentation ↗";
    els.selected.append(link);
  }

  updateButtons();
}

function updateButtons() {
  const disabled = !canFlash || busy || selected === null;
  els.flashButton.disabled = disabled;
  els.eraseButton.disabled = disabled;
  els.eraseFirst.disabled = disabled;
}

function setBusy(value) {
  busy = value;
  els.filter.disabled = value;
  for (const card of els.grid.children) {
    card.disabled = value;
  }
  updateButtons();
}

function friendlyError(err) {
  if (!err) {
    return "Unknown error.";
  }
  const message = typeof err === "string" ? err : err.message || String(err);
  if (/Failed to connect with the device/i.test(message)) {
    return "Could not connect to the device. Make sure the USB cable supports data, close other serial monitors, and put the board in download mode (hold BOOT, press RESET, release BOOT).";
  }
  return message;
}

function showError(err) {
  console.error(err);
  els.browserWarning.hidden = false;
  els.browserWarning.textContent = friendlyError(err);
}

async function loadEsptool() {
  if (!esptoolModule) {
    try {
      esptoolModule = await import(ESPTOOL_URL);
    } catch (err) {
      esptoolModule = null;
      throw new Error("Could not load the flashing library from unpkg.com. Check your internet connection and reload the page.");
    }
  }
  return esptoolModule;
}

async function downloadFirmware(device) {
  const url = new URL(`${device.id}.bin`, FIRMWARE_BASE);
  let response;
  try {
    response = await fetch(url, { cache: "no-store" });
  } catch (err) {
    throw new Error(`Could not download firmware from ${url.href}. Check your internet connection.`);
  }
  if (!response.ok) {
    throw new Error(`Firmware for ${device.name} is not available (${response.status}). The flasher has to be served together with the built firmware files — see the README.`);
  }
  const data = new Uint8Array(await response.arrayBuffer());
  const bootloaderOffset = BOOTLOADER_OFFSETS[device.chip];
  if (data.length < 0x10000 || (bootloaderOffset !== undefined && data[bootloaderOffset] !== IMAGE_MAGIC)) {
    throw new Error(`The file at ${url.href} is not a valid ESP firmware image for ${device.name}.`);
  }
  appendLog(`Downloaded ${device.id}.bin (${Math.round(data.length / 1024)} KB)\n`);
  return data;
}

async function resetDevice(transport, loader) {
  if (!transport || !loader) {
    return;
  }
  try {
    await transport.setRTS(true);
    await sleep(100);
    await loader.after();
  } catch (err) {
    console.debug("Reset failed", err);
  }
}

async function disconnect(transport, port) {
  if (transport) {
    try {
      await transport.disconnect();
    } catch (err) {
      console.debug("Disconnect failed", err);
    }
  }
  try {
    if (port && (port.readable || port.writable)) {
      await port.close();
    }
  } catch (err) {
    console.debug("Port close failed", err);
  }
}

async function flashDevice(mode, port) {
  const device = selected;
  let transport = null;
  let loader = null;

  clearLog();
  els.logBox.hidden = false;
  els.logBox.open = false;
  els.progress.hidden = false;
  els.progressFill.className = "progress-fill";
  els.progressFill.style.width = "0%";
  setStatus(mode === "erase" ? "Preparing to erase flash…" : "Preparing to flash…");
  setIndeterminate();

  try {
    const firmware = mode === "erase" ? null : await downloadFirmware(device);
    setStatus("Loading flashing library…");
    const { ESPLoader, Transport } = await loadEsptool();

    transport = new Transport(port);
    loader = new ESPLoader({
      transport,
      baudrate: device.baud || 460800,
      romBaudrate: 115200,
      terminal,
      debugLogging: false,
      enableTracing: false,
    });

    setStatus("Connecting to device… (hold BOOT and press RESET if the device is not detected)");
    appendLog(`\nConnecting to ${device.name}…\n`);
    await loader.main();

    const detectedChip = loader.chip ? loader.chip.CHIP_NAME : "unknown";
    appendLog(`\nDetected chip: ${detectedChip}\n`);
    if (detectedChip !== device.chip) {
      throw new Error(`Detected ${detectedChip}, but ${device.name} requires ${device.chip}. Select the matching board and try again.`);
    }

    if (mode === "erase" || els.eraseFirst.checked) {
      setStatus("Erasing flash…");
      setIndeterminate();
      appendLog("\nErasing entire flash…\n");
      await loader.eraseFlash();
      appendLog("\nFlash erased.\n");
    }

    if (mode !== "erase") {
      setStatus("Writing firmware… 0%");
      setProgress(0);
      await loader.writeFlash({
        fileArray: [{ data: firmware, address: 0 }],
        flashSize: "keep",
        flashMode: "keep",
        flashFreq: "keep",
        eraseAll: false,
        compress: true,
        reportProgress: (_index, written, total) => {
          const percent = total > 0 ? (written / total) * 100 : 0;
          setProgress(percent);
          setStatus(`Writing firmware… ${Math.floor(percent)}%`);
        },
      });
      setProgress(100);
      appendLog("\nFirmware written successfully.\n");
    }

    await resetDevice(transport, loader);
    appendLog("\nDevice reset.\n");

    els.progressFill.classList.remove("indeterminate", "error");
    els.progressFill.classList.add("done");
    els.progressFill.style.width = "100%";
    if (mode === "erase") {
      setStatus("Flash erased. The board is now empty — flash a firmware to use it again.", "success");
    } else {
      setStatus("Done! Firmware flashed successfully. The device is rebooting and starts the Wi-Fi access point testThing.", "success");
    }
  } catch (err) {
    console.error(err);
    const message = friendlyError(err);
    appendLog(`\nERROR: ${message}\n`);
    setStatus(message, "error");
    els.logBox.open = true;
    els.progressFill.classList.remove("indeterminate", "done");
    els.progressFill.classList.add("error");
    await resetDevice(transport, loader);
  } finally {
    await disconnect(transport, port);
  }
}

async function runAction(mode) {
  if (busy || !selected || !canFlash) {
    return;
  }

  // requestPort() has to run during the click gesture, so call it before any await.
  let port;
  try {
    port = await navigator.serial.requestPort();
  } catch (err) {
    if (err && err.name === "NotFoundError") {
      return;
    }
    showError(err);
    return;
  }
  if (!port) {
    return;
  }

  els.browserWarning.hidden = true;
  setBusy(true);
  try {
    await flashDevice(mode, port);
  } finally {
    setBusy(false);
  }
}

function init() {
  setupSupport();
  renderDevices();
  renderSelected();
  updateButtons();
  els.filter.addEventListener("input", applyFilter);
  els.flashButton.addEventListener("click", () => runAction("flash"));
  els.eraseButton.addEventListener("click", () => runAction("erase"));
}

init();
