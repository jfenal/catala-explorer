export function spreadsheetRows(text) {
  const source = text.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n").replaceAll("\r", "\n")
    .replace(/^(?:[ \t]*\n)+/, "");
  const firstLine = source.match(/^(?:"(?:[^"]|"")*"|[^"\n])*/)?.[0] ?? "";
  const delimiter = firstLine.replace(/"(?:[^"]|"")*"/g, "").includes("\t") ? "\t" : ",";
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  let closed = false;
  const finishCell = () => {
    row.push(cell);
    cell = "";
    closed = false;
  };
  const finishRow = () => {
    finishCell();
    if (row.some(value => value.trim())) rows.push(row);
    row = [];
  };
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (quoted) {
      if (character !== '"') cell += character;
      else if (source[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (character === delimiter) finishCell();
    else if (character === "\n") finishRow();
    else if (closed) throw new Error("Separate quoted cells with a tab or comma.");
    else if (character === '"' && !cell) quoted = true;
    else cell += character;
  }
  if (quoted) throw new Error("Close the quoted cell before previewing.");
  finishRow();
  return rows;
}

export function matchColumns(headings, keys) {
  const normalize = value => value.normalize("NFC").toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const available = new Set(keys);
  return headings.map(heading => {
    const matches = [...available].filter(key => normalize(key) === normalize(heading));
    if (matches.length !== 1) return "";
    available.delete(matches[0]);
    return matches[0];
  });
}
