import Papa from "papaparse";

type Row = Record<string, unknown>;

/** Text a spreadsheet would run as a formula, also behind apostrophes that are part of the value. */
const FORMULA = /^'*[=+\-@＝＋－＠\t\r\n]/;

/**
 * The same behind a character at which a spreadsheet may split the file: with
 * European settings Excel takes semicolons, and a formula inside a text would
 * get a cell of its own. Spaces and quotes before it do not help, spreadsheets
 * drop them. Every character is looked at once, also in a text of many line breaks.
 */
const INNER_FORMULA = /([;\t|\r\n][^\S\t\r\n]*)(['"]*)(?=[=+\-@＝＋－＠])/g;

/** An apostrophe in front keeps such text a text. `unescapeFormula` removes exactly these again. */
const escapeFormula = (value: unknown) => {
  if (typeof value !== "string") return value;
  const text = value.replace(INNER_FORMULA, "$1'$2");
  return FORMULA.test(value) ? `'${text}` : text;
};
const unescapeFormula = (value: string) => {
  const text = value.startsWith("'") && FORMULA.test(value) ? value.slice(1) : value;
  return text.replace(INNER_FORMULA, (_, separator: string, marks: string) => separator + (marks.startsWith("'") ? marks.slice(1) : marks));
};

export function toCsv(columns: string[], rows: Row[]) {
  return Papa.unparse({ fields: columns, data: rows.map((r) => columns.map((c) => escapeFormula(r[c] ?? ""))) });
}

export interface CsvTable {
  /** Named columns, in the order of the file. */
  columns: string[];
  /** Row of the column names. All row numbers are the ones a spreadsheet shows. */
  headerRow: number;
  /** Rows that could be read. The others are in `errors`. */
  rows: Row[];
  rowNumbers: number[];
  errors: { row: number; message: string }[];
  /** Positions of columns that have values but no name. */
  unnamed: number[];
}

const isBlank = (cell: string) => cell.trim() === "";

/** Column names contain no separators, so the most frequent one in the first line is the one the file uses. */
function delimiterOf(text: string) {
  const header = text.trimStart().split(/[\r\n]/, 1)[0];
  const count = (delimiter: string) => header.split(delimiter).length;
  return [",", ";", "\t", "|"].reduce((best, delimiter) => (count(delimiter) > count(best) ? delimiter : best));
}

const QUOTE_ERRORS: Record<string, string> = {
  MissingQuotes: "A quote is opened but never closed",
  InvalidQuotes: "Text follows a closing quote; write quotes inside a value twice",
};

export function parseCsv(input: string): CsvTable {
  const text = input.replace(/^\uFEFF/, "");
  const { data: lines, errors: quoteErrors } = Papa.parse<string[]>(text, { delimiter: delimiterOf(text) });
  const quoteError = new Map(quoteErrors.toReversed().map(({ row, code }) => [row, QUOTE_ERRORS[code]])); // the first one of a row counts
  const headerIndex = Math.max(0, lines.findIndex((line) => !line.every(isBlank)));
  const names = (lines[headerIndex] ?? []).map((name) => name.trim());
  const width = names.findLastIndex(Boolean) + 1;
  const columns = names.filter(Boolean);

  const table: CsvTable = { columns, headerRow: headerIndex + 1, rows: [], rowNumbers: [], errors: [], unnamed: [] };
  const unnamed = new Set<number>();
  let swallowed = 0;
  lines.forEach((line, index) => {
    const row = index + 1 + swallowed;
    const report = (message: string) => table.errors.push({ row, message });
    const broken = quoteError.get(index);
    if (broken) {
      report(broken);
      // The parser reads on to the next quote, while a spreadsheet shows the lines up to there as rows.
      swallowed += line.join("").split(/\r\n|[\r\n]/).length - 1;
    } else if (index === headerIndex) {
      for (const name of new Set(columns.filter((name, i) => columns.indexOf(name) !== i))) report(`Column "${name}" appears more than once`);
    } else if (line.every(isBlank)) {
      return;
    } else if (line.length < width || !line.slice(names.length).every(isBlank)) {
      report(`Has ${line.length} cells, but there are ${width} columns`);
    } else {
      const record: Row = {};
      names.forEach((name, i) => {
        if (name) record[name] = unescapeFormula(line[i]);
        else if (!isBlank(line[i] ?? "")) unnamed.add(i + 1);
      });
      table.rows.push(record);
      table.rowNumbers.push(row);
    }
  });
  return { ...table, unnamed: [...unnamed] };
}
