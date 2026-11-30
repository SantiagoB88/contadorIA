import { prisma } from "@/lib/db";
import { TOKEN_TYPE } from "@/lib/constants";
import { hashToken } from "@/lib/crypto";
import { restoreDemoAccounts } from "@/lib/demo-accounts";
import { AuthShell } from "@/components/AuthShell";
import { ActivateForm } from "@/components/auth/AuthForms";

export const metadata = { title: "Activar mi cuenta · ContadorIA" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

// Abrir esta página NO consume el enlace (una vista previa del correo puede abrirlo sola): se consume recién al
// guardar la contraseña elegida (POST).
export default async function ActivarPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const token = typeof sp.token === "string" ? sp.token : "";
  await restoreDemoAccounts(); // demo de Vercel: el enlace puede ser de otra copia del servidor
  const row = token
    ? await prisma.authToken.findUnique({ where: { tokenHash: hashToken(token) }, include: { user: { select: { email: true, active: true } } } })
    : null;
  const usable = !!row && row.type === TOKEN_TYPE.ACTIVAR_CUENTA && !row.usedAt && row.expiresAt >= new Date() && row.user.active;

  return (
    <AuthShell title="Activar mi cuenta">
      {usable ? (
        <ActivateForm token={token} email={row!.user.email} />
      ) : (
        <div className="space-y-3 text-sm text-slate-600" role="alert">
          <p>Este enlace ya se usó, venció o fue reemplazado por uno más nuevo.</p>
          <p>
            Si ya elegiste tu contraseña, <a href="/login" className="font-medium text-brand-700 hover:underline">ingresá acá</a>. Si no, pedí
            un correo nuevo desde WhatsApp: <strong>Mi cuenta → Entrar a la web → Reenviar correo</strong>.
          </p>
        </div>
      )}
    </AuthShell>
  );
}
