import { describe, expect, test } from 'vitest';
import { emptyWallet, newProfile, proposeFill } from './wallet';
import { lessonsFromForm, suggestionsFor, withHistory } from './learn';

// From the break-test of 2026-12-31 (docs/bugs/BUGS.md, A6, A7 and A23). Each failed before its fix. Everyone here is made up.
const me = newProfile('Me');
Object.assign(me.details, { nameAr: 'محمد', nameEn: 'Mohammed', nationalId: '1098765432', passportNo: 'A1234567', birthDate: '1990-03-07', phone: '0501234567', email: 'm@example.sa', employer: 'ZOOD', jobTitle: 'Engineer' });
const fill = (label: string) => proposeFill([{ name: 'Text1', label, current: '' }], me, {})[0]?.value ?? '';

describe("another person's field never gets my details", () => {
  test.each(['Emergency contact name', 'Emergency contact number', 'اسم شخص للطوارئ', 'رقم جوال شخص للطوارئ', 'Manager name', 'اسم المدير المباشر', 'Manager email', 'Father name', 'اسم الأب', 'Spouse name', 'اسم الزوجة', 'رقم هوية الزوجة', 'اسم الكفيل', 'رقم هوية الكفيل', 'Witness name', 'اسم الشاهد', 'Project name', 'اسم المشروع', 'اسم المورد'])('%s', (label) => expect(fill(label)).toBe(''));
});
describe('a field that asks for something else about a document or the company', () => {
  test.each(['مكان الميلاد', 'Iqama expiry date', 'تاريخ انتهاء الهوية', 'تاريخ إصدار الهوية', 'مكان إصدار الهوية', 'Passport issue date', 'تاريخ إصدار الجواز', 'Company address', 'عنوان الشركة', 'هاتف الشركة', 'Company email'])('%s', (label) => expect(fill(label)).toBe(''));
});
test("a manager's name or an emergency number typed in a form is not offered, ticked, as my own", () => {
  for (const [label, value] of [['Emergency contact number', '0559998888'], ['اسم الأب', 'سعد'], ['Manager name', 'Sara Khan']] as const)
    expect(lessonsFromForm([{ name: 'Text1', label, value }], newProfile('Me'), { labels: {}, never: [], history: {} }).filter((l) => l.confident && !l.target.startsWith('custom.')), label).toEqual([]);
});
test('a label "Constructor" does not stop the whole fill', () => expect(() => fill('Constructor')).not.toThrow());
test('a field called "Constructor" can be remembered too, and offered again', () => {
  const wallet = withHistory(emptyWallet('Me'), 'constructor', 'Nesma');
  expect(wallet.history.constructor).toEqual(['Nesma']);
  expect(suggestionsFor({ name: 'Text1', label: 'Constructor' }, me, wallet)).toEqual(['Nesma']);
  expect(suggestionsFor({ name: 'Text1', label: 'Constructor' }, me, emptyWallet('Me'))).toEqual([]);
});
