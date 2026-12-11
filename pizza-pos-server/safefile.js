// Step 263: settings files that survive a power cut.
// write(): the new text goes to "<file>.tmp", is forced onto the disk (fsync), the old good file is kept as "<file>.bak", then the
// new file takes the name in one step (rename). A cut at any moment leaves either the old or the new file, never half of one.
// readJson(): if the file is missing or broken (e.g. cut by an older version), the ".bak" copy is used instead of silently going
// back to the defaults (which would, for example, forget the printers).
const fs = require("fs");
function write(file, text) {
  const tmp = file + ".tmp";
  const fd = fs.openSync(tmp, "w");
  try { fs.writeSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  try { if (fs.existsSync(file) && JSON.parse(fs.readFileSync(file, "utf8"))) fs.copyFileSync(file, file + ".bak"); } catch { /* the old one was broken: no .bak from it */ }
  fs.renameSync(tmp, file);
}
const writeJson = (file, obj) => write(file, JSON.stringify(obj, null, 2));
function readJson(file) {
  for (const f of [file, file + ".bak"]) {
    try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { /* try the next */ }
  }
  throw new Error("no readable " + file);
}
module.exports = { write, writeJson, readJson };
