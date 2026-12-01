// Tarjeta de contacto del WhatsApp de ContadorIA. WhatsApp no deja que una empresa se agende sola en el teléfono de
// nadie: lo más cerca es mandar la tarjeta (un toque y queda guardado como "ContadorIA") y ofrecerla en la web.
// Usa el número público (WHATSAPP_PUBLIC_NUMBER, con código de país). Sin número configurado no se ofrece nada.

export const CONTACT_NAME = "ContadorIA";

export type ContactCard = { name: string; phoneDigits: string; phoneDisplay: string; url: string | null };

/** "5491155550000" → "+54 9 11 5555-0000" (solo para mostrar; WhatsApp usa los dígitos). */
export function displayPhone(digits: string): string {
  const m = /^549(11)(\d{4})(\d{4})$/.exec(digits);
  if (m) return `+54 9 ${m[1]} ${m[2]}-${m[3]}`;
  return `+${digits}`;
}

export function contactCard(): ContactCard | null {
  const digits = (process.env.WHATSAPP_PUBLIC_NUMBER ?? "").replace(/\D/g, "");
  if (digits.length < 10) return null;
  const url = process.env.APP_URL ? process.env.APP_URL.replace(/\/$/, "") : null;
  return { name: CONTACT_NAME, phoneDigits: digits, phoneDisplay: displayPhone(digits), url };
}

const vEscape = (s: string) => s.replace(/\\/g, "\\\\").replace(/,/g, "\\,").replace(/;/g, "\\;");

/** vCard 3.0 (la abren Android, iPhone y las agendas de escritorio). */
export function contactVcf(card: ContactCard): string {
  return [
    "BEGIN:VCARD",
    "VERSION:3.0",
    `FN:${vEscape(card.name)}`,
    `N:;${vEscape(card.name)};;;`,
    `ORG:${vEscape(card.name)}`,
    `TEL;TYPE=CELL;waid=${card.phoneDigits}:+${card.phoneDigits}`,
    ...(card.url ? [`URL:${card.url}`] : []),
    "NOTE:WhatsApp de ContadorIA. Nunca te vamos a pedir tu clave fiscal ni tu contraseña por chat.",
    "END:VCARD",
    "",
  ].join("\r\n");
}
