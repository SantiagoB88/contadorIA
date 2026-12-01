import { getCurrentUser } from "@/lib/auth";
import { authorizedInvoicePdf } from "@/modules/billing/pdf-file";

export const dynamic = "force-dynamic";

/** Descarga del PDF. Se autoriza en cada pedido: una URL guardada deja de servir si se revoca el acceso. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return new Response("No autenticado", { status: 401 });

  const { id } = await params;
  const file = await authorizedInvoicePdf(user, id);
  if (!file) return new Response("No encontrado", { status: 404 });

  return new Response(Buffer.from(file.bytes), {
    headers: {
      "Content-Type": "application/pdf",
      // inline: en el celular se abre directo en el visor; el nombre sirve igual al guardarlo.
      "Content-Disposition": `inline; filename="${file.fileName}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
