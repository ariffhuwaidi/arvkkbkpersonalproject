/**
 * Turns a phone number as typed in the clinic ("012-345 6789", "+60 12-345 6789",
 * "6012 3456789") into the digits a WhatsApp link needs ("60123456789").
 * Local numbers starting with 0 get Malaysia's country code. Returns '' when the
 * result is too short or too long to be a real number.
 */
export function toWhatsAppNumber(phone?: string): string {
  let digits = (phone || '').replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2); // 0060... international prefix
  else if (digits.startsWith('0')) digits = '60' + digits.slice(1);
  return digits.length >= 10 && digits.length <= 15 ? digits : '';
}
