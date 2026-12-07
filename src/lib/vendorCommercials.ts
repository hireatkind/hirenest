/** Versioned requirement quotations. Completed invoices must retain their own snapshots. */
export interface VendorCommercial {
  version: 1;
  mode: 'percentage' | 'fixed';
  charge: string;
  vendorPercent: string;
  gstPercent: string;
  tax: 'inclusive' | 'exclusive';
}
function units(value: string, precision: number): bigint {
  if (!/^\d+(\.\d+)?$/.test(value)) throw new Error('Enter a non-negative decimal amount.');
  const [whole, fraction = ''] = value.split('.');
  if (fraction.length > precision) throw new Error(`Use at most ${precision} decimal places.`);
  return BigInt(whole) * 10n ** BigInt(precision) + BigInt(fraction.padEnd(precision, '0') || '0');
}
const round = (n: bigint, d: bigint) => (n + d / 2n) / d;
export function validateCommercial(c: VendorCommercial) {
  if (c.version !== 1 || !['fixed','percentage'].includes(c.mode) || !['inclusive','exclusive'].includes(c.tax)) throw new Error('Invalid commercial configuration.');
  const charge = units(c.charge, c.mode === 'percentage' ? 6 : 2);
  if (c.mode === 'percentage' && charge > 100000000n) throw new Error('Percentage charge cannot exceed 100%.');
  if (units(c.vendorPercent, 2) > 10000n) throw new Error('Vendor share must be between 0 and 100%.');
  if (units(c.gstPercent, 2) > 10000n) throw new Error('GST must be between 0 and 100%.');
  return c;
}
export function splitCommercial(c: VendorCommercial, agreedBase = '0') {
  validateCommercial(c);
  const charge = c.mode === 'fixed' ? units(c.charge, 2) : round(units(agreedBase, 2) * units(c.charge, 6), 100000000n);
  const rate = units(c.gstPercent, 2);
  const net = c.tax === 'inclusive' ? round(charge * 10000n, 10000n + rate) : charge;
  const gst = c.tax === 'inclusive' ? charge - net : round(net * rate, 10000n);
  const vendor = round(net * units(c.vendorPercent, 2), 10000n);
  return { net, gst, gross: net + gst, vendor, hirenest: net - vendor };
}
export function splitCharge(c: VendorCommercial) {
  validateCommercial(c);
  const precision = c.mode === 'percentage' ? 6 : 2;
  const total = units(c.charge, precision);
  const vendor = round(total * units(c.vendorPercent, 2), 10000n);
  const display = (n: bigint) => {
    const scale = 10n ** BigInt(precision);
    return `${n / scale}.${String(n % scale).padStart(precision, '0')}`.replace(/\.?0+$/, '');
  };
  return { vendor: display(vendor), hirenest: display(total - vendor) };
}
export function readCommercial(raw?: string | null): VendorCommercial | null {
  if (!raw) return null;
  try { return validateCommercial(JSON.parse(raw)); } catch { return null; }
}
