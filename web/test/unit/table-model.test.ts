import { describe, expect, it } from 'vitest';

import { markdownParser } from '../../src/language';
import { type CellModel, tableModel } from '../../src/table-model';

const TEXT = '| a<br>b | `x<br>y` | c |\n| - | - | - |\n';

function headerCells(html: boolean): CellModel[] {
  const table = markdownParser.parse(TEXT).topNode.getChild('Table');
  if (!table) throw new Error('no table');
  return tableModel(table, (from, to) => TEXT.slice(from, to), html).rows[0]?.cells ?? [];
}

describe('table cell line breaks', () => {
  it('keeps the source range of each rendered <br> only', () => {
    const [first, code, plain] = headerCells(true);
    expect(first?.breaks).toEqual([{ from: 3, to: 7 }]);
    expect(code?.breaks).toEqual([]);
    expect(plain?.breaks).toEqual([]);
    for (const cell of headerCells(false)) expect(cell.breaks).toEqual([]);
  });
});
