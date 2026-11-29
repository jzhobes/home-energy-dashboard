import { PDFParse } from 'pdf-parse';

const billDate = '(\\d{1,2}/\\d{1,2}/\\d{2}(?:\\d{2})?)';
const amount = '(-?)\\$([\\d,]+\\.\\d{2})';

function toIsoDate(value) {
  const [month, day, year] = value.split('/');
  return `${year.length === 2 ? '20' + year : year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
}

function readCents(text, label) {
  const match =
    text.match(new RegExp(`^${amount}[ \\t]+${label}[ \\t]*$`, 'im')) ??
    text.match(new RegExp(`^${label}[ \\t]+${amount}[ \\t]*$`, 'im'));
  if (match) {
    return Number(match[1] + match[2].replace(/[,.]/g, ''));
  }
}

/**
 * Keeps the latest statement for each service period in the configured
 * single-account gas folder.
 */
export function reconcileGasBills(bills) {
  const cycles = new Map();
  for (const bill of [...bills].sort((a, b) => b.date.localeCompare(a.date))) {
    const key = `${bill.serviceStart}/${bill.serviceEnd}`;
    const latest = cycles.get(key);
    if (!latest) {
      cycles.set(key, bill);
    } else if (
      bill.date === latest.date &&
      (bill.therms !== latest.therms || bill.cost !== latest.cost)
    ) {
      throw new Error(`Conflicting Eversource statements dated ${bill.date} for ${key}`);
    }
  }
  return cycles.values();
}

export default class EversourceParser {
  /**
   * Parses an Eversource Gas bill PDF buffer.
   *
   * @param {Buffer} buffer
   * @returns {Promise<{
   *   date: string,
   *   serviceStart: string,
   *   serviceEnd: string,
   *   therms: number,
   *   cost: number,
   *   priorBillAdjustment: number,
   *   type: string
   * } | null>}
   */
  async parse(buffer) {
    let parser = null;
    try {
      parser = new PDFParse({ data: buffer });
      const data = await parser.getText();
      const text = data.text;

      const date = text.match(new RegExp(`Statement\\s+Date:\\s+${billDate}`, 'i'))?.[1];
      const periods = [
        ...text.matchAll(new RegExp(`Service from\\s+${billDate}\\s*-\\s*${billDate}`, 'gi')),
      ];
      const usage = [...text.matchAll(/=\s*([\d,]+(?:\.\d+)?)\s*Therms\s+Billed\s+Usage/gi)];
      const currentCharges = readCents(text, 'Total Current Charges');
      const priorBillAdjustment = readCents(text, 'Prior Bill Adjustments') ?? 0;
      if (
        !date ||
        !periods.length ||
        periods.length !== usage.length ||
        currentCharges === undefined
      ) {
        throw new Error('Missing Eversource statement date, service periods, usage, or charges');
      }

      const starts = periods.map((period) => toIsoDate(period[1])).sort();
      const ends = periods.map((period) => toIsoDate(period[2])).sort();
      // Current charges already include the signed adjustment for earlier bills.
      return {
        date: toIsoDate(date),
        serviceStart: starts[0],
        serviceEnd: ends.at(-1),
        therms: usage.reduce((sum, match) => sum + Number(match[1].replace(/,/g, '')), 0),
        cost: (currentCharges - priorBillAdjustment) / 100,
        priorBillAdjustment: priorBillAdjustment / 100,
        type: 'Eversource',
      };
    } catch (e) {
      console.error('Error parsing Eversource PDF:', e);
      return null;
    } finally {
      await parser?.destroy?.();
    }
  }
}
