import { contactCard, contactVcf } from "@/lib/whatsapp-contact";

// Tarjeta de contacto pública (solo el nombre, el número público y la web: nada de ninguna cuenta).
export const dynamic = "force-dynamic";

export function GET() {
  const card = contactCard();
  if (!card) return new Response("No hay un número de WhatsApp configurado.", { status: 404 });
  return new Response(contactVcf(card), {
    headers: {
      "Content-Type": "text/vcard; charset=utf-8",
      "Content-Disposition": 'attachment; filename="ContadorIA.vcf"',
      "Cache-Control": "no-store",
    },
  });
}
