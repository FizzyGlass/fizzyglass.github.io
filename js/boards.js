// boards.js — the boards and firmware offered in step 1 of the flasher.
//
// Choosing a board in the page loads the first entry of its `firmware` list by itself, so keep the newest first.
// To add firmware: put the .bin next to web_flasher.html (or in a folder under it) and add a line to the
// board's `firmware` list. `file` is the path from web_flasher.html, `offset` is the flash offset
// (0x0000 for a merged image that includes the bootloader, 0x10000 for an app-only image).
// `syncTime: true` marks firmware that accepts the clock command; the flasher then sets the
// board's clock right after flashing it (if that option is ticked in step 3).
// To add a board: add another object to the list. The Firmware list follows the Board choice.
window.BOARDS = [
  {
    id: "fnk0104n",
    name: "Freenove/Hosyond FNK0104N (ESP32-S3, 3.5\" 480x320)",
    firmware: [
      { name: "MeshMash 0.2.0 (Latest)", file: "./firmware/MeshMash.bin", offset: "0x0000", syncTime: true },
    ],
  },
  {
    id: "fnk0104s",
    name: "Freenove FNK0104S (ESP32-S3, 4.0\" 480x320)",
    firmware: [
      { name: "MeshMash 0.2.0 (Latest)", file: "./firmware/MeshMash-fnk0104s.bin", offset: "0x0000", syncTime: true },
    ],
  },
];
