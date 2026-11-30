import { expect, test, type Page } from "@playwright/test";
import { USERS, login } from "./helpers";

// Recorrido completo del bot con el simulador visual y la web, tocando botones y listas como en WhatsApp:
// alta desde el bot, aprobación del estudio, vinculación, consulta, solicitud con adjunto y respuesta del estudio.

const uid = () => Date.now().toString(36).slice(-5);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function fakeCuit(): string {
  const weights = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  for (;;) {
    const body = "20" + String(Math.floor(Math.random() * 1e8)).padStart(8, "0");
    const sum = weights.reduce((acc, w, i) => acc + w * Number(body[i]), 0);
    let check = 11 - (sum % 11);
    if (check === 11) check = 0;
    if (check !== 10) return body + check;
  }
}

const conversation = (page: Page) => page.getByLabel("Conversación");
const lastReply = (page: Page, text: RegExp) => expect(conversation(page).getByText(text).last()).toBeVisible();
const outCount = (page: Page) => page.locator('[data-dir="out"]').count();

/** Hace algo en el chat y espera a que llegue una respuesta nueva que coincida. */
async function act(page: Page, action: () => Promise<void>, expectReply: RegExp) {
  const before = await outCount(page);
  await action();
  await newReply(page, before, expectReply);
}

/** Espera una respuesta del bot posterior a `before` (cantidad de mensajes salientes) que coincida. */
async function newReply(page: Page, before: number, expectReply: RegExp) {
  await expect
    .poll(async () => (await page.locator('[data-dir="out"]').allInnerTexts()).slice(before).some((t) => expectReply.test(t)), { timeout: 20_000 })
    .toBe(true);
}

async function chat(page: Page, text: string, expectReply: RegExp) {
  await act(
    page,
    async () => {
      await page.locator("#sim-text").fill(text);
      await page.getByRole("button", { name: "Enviar", exact: true }).click();
    },
    expectReply,
  );
}

/** Toca un botón de respuesta del último mensaje que lo tenga. */
async function tap(page: Page, title: string, expectReply: RegExp) {
  await act(page, () => conversation(page).getByRole("button", { name: title, exact: true }).last().click(), expectReply);
}

/** Abre la última lista y elige una fila (el nombre accesible de la fila empieza con su título). */
async function pick(page: Page, row: string, expectReply: RegExp) {
  await act(
    page,
    async () => {
      // La fila tiene que ser de la última lista (no un botón con el mismo título de un mensaje anterior).
      const lastList = conversation(page).locator('[data-dir="out"]').filter({ has: page.getByRole("button", { name: /^☰/ }) }).last();
      const option = lastList.getByRole("button", { name: new RegExp(`^${esc(row)}`) }).last();
      await expect(async () => {
        const toggle = lastList.getByRole("button", { name: /^☰/ });
        if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
        await expect(option).toBeVisible({ timeout: 2_000 });
      }).toPass({ timeout: 15_000 });
      await option.click();
    },
    expectReply,
  );
}

/** Cambia de cuenta como una persona: Ingresar → "Cerrar sesión y entrar con otra cuenta" → ingresar (sin borrar cookies). */
async function switchAccount(page: Page, email: string, password: string) {
  await page.goto("/login");
  const other = page.getByRole("button", { name: /Cerrar sesión y entrar con otra cuenta/ });
  if (await other.isVisible()) {
    await other.click();
    await page.waitForURL(/\/login$/, { waitUntil: "commit" });
  }
  await page.getByLabel(/^(Correo electrónico|Correo, CUIT o DNI)$/).fill(email);
  await page.getByLabel("Contraseña").fill(password);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await page.waitForURL(/\/(dashboard|perfil|admin)/, { waitUntil: "commit" });
}

const pdf = { name: "constancia.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n% prueba\n%%EOF\n") };

test("alta por chat → acceso inmediato → ingreso con contraseña temporal → consulta → solicitud con adjunto → respuesta del estudio", async ({ page }) => {
  const id = uid();
  const email = `wa.${id}@ejemplo.com`;
  const name = `Monotributista ${id}`;

  // 1. Con su propio número de prueba (nuevo), la persona se da de alta por el chat.
  await login(page, USERS.admin); // el simulador pide una sesión iniciada
  await page.goto("/dev/whatsapp");
  await page.getByRole("button", { name: "Usar un número nuevo" }).click();
  await expect(conversation(page).getByText(/Todavía no hay mensajes/)).toBeVisible();
  await expect(page.getByLabel("Quién escribe")).toHaveValue(/^\+5491155550[1-9]\d\d$/);
  // Solo se ofrece una clienta de ejemplo, no la lista de clientes.
  await expect(page.getByLabel("Quién escribe").locator("option")).toHaveCount(2);
  await chat(page, "hola", /¿Cómo querés empezar\?/);
  await tap(page, "Quiero registrarme", /Te creo la cuenta acá mismo/);
  await tap(page, "Empezar", /nombre y apellido/);
  await chat(page, name, /correo electrónico/);
  await chat(page, email, /CUIT/);
  await chat(page, "20-12345678-0", /tendría que ser 6/);
  await chat(page, fakeCuit(), /A qué te dedicás/);
  // Después de la actividad se pide la fecha de inicio (se puede dejar para después).
  await chat(page, "Servicios de prueba", /fecha de inicio de actividad/);
  await tap(page, "La cargo después", /Revisá tus datos/);
  await tap(page, "Crear mi cuenta", /Creamos tu cuenta y vinculamos este WhatsApp/);
  // Ya no se da una contraseña por chat: se manda el correo con el botón "Activar mi cuenta".
  await lastReply(page, new RegExp(`Te mandamos un correo a ${esc(email)} con el botón`));
  await expect(conversation(page).getByText(/Contraseña temporal/)).toHaveCount(0);
  // CUIT nuevo en el estudio: acceso inmediato, sin esperar al administrador.
  await lastReply(page, /Ya tenés acceso a tu panel/);

  // 2. Todo en la misma ventana, como lo usa una persona: el estudio ve el alta en Accesos ("Clientes nuevos").
  const web = await page.context().newPage();
  await web.goto("/admin/accesos");
  await expect(web.getByRole("heading", { name: /Clientes nuevos/ })).toBeVisible();
  await expect(web.getByText(new RegExp(`${name} · CUIT`)).first()).toBeVisible();
  await expect(web.locator("li", { hasText: email }).getByText(/WhatsApp \+54 9 11/)).toBeVisible();

  // 3. El correo de activación (bandeja de prueba): un único botón que abre /activar. Abrir el enlace dos veces (como
  // la vista previa de un correo) no lo consume; elegir la contraseña entra directo al panel.
  await web.goto("/dev/correos");
  const mail = web.locator("li, article, section", { hasText: "Activá tu cuenta de ContadorIA" }).filter({ hasText: email }).first();
  const href = await mail.getByRole("link", { name: /\/activar\?token=/ }).first().getAttribute("href");
  expect(href).toMatch(/\/activar\?token=/);
  await web.context().clearCookies({ name: "cs_session" });
  await web.goto(href!);
  await expect(web.getByText(email)).toBeVisible();
  await web.goto(href!);
  await web.getByLabel("Tu contraseña").fill("MiClave2026");
  await web.getByLabel("Repetila").fill("MiClave2026");
  await web.getByRole("button", { name: "Activar y entrar" }).click();
  await web.waitForURL(/\/dashboard/, { waitUntil: "commit" });
  await expect(web.getByRole("heading", { level: 1 })).toHaveText(name);
  // El enlace no sirve dos veces.
  await web.goto(href!);
  await expect(web.getByText(/ya se usó, venció o fue reemplazado/)).toBeVisible();
  // Volver a ingresar con la contraseña nueva también funciona.
  await switchAccount(web, email, "MiClave2026");
  await expect(web.getByRole("heading", { level: 1 })).toHaveText(name);
  // Vuelve el estudio para atender la solicitud (paso 7).
  await switchAccount(web, USERS.admin, "Demo1234!");

  // 5. Ahora el bot muestra el menú y datos reales del contribuyente (sin facturación cargada: lo dice).
  await chat(page, "menu", new RegExp(`Estás consultando ${esc(name)}`));
  await pick(page, "Mi resumen", /No hay información disponible para este período/);
  await chat(page, "menu", /¿Qué necesitás\?/);
  await pick(page, "Deudas y vencimientos", /¿Qué querés ver\?/);
  await pick(page, "Próximos vencimientos", /Todavía no hay (vencimientos informados|una revisión de deudas)/);

  // 6. Crea una solicitud desde el bot, con un PDF adjunto, y la confirma.
  const body = `Necesito la constancia ${id}`;
  await chat(page, "menu", /¿Qué necesitás\?/);
  await pick(page, "Mi estudio", /¿Qué necesitás\?/);
  await tap(page, "Nueva consulta", /¿Sobre qué es\?/);
  await pick(page, "Documentación", /Contame en un mensaje/);
  await chat(page, body, /¿Querés adjuntar un archivo/);
  await tap(page, "Adjuntar archivo", /Mandá el archivo/);
  await act(page, () => page.locator("#sim-file").setInputFiles(pdf), /Adjunto: constancia\.pdf/);
  // Un "sí" escrito no confirma.
  await chat(page, "sí", /No tomo un "sí" escrito/);
  await tap(page, "Enviar al estudio", /quedó enviada al estudio/);
  const code = (await conversation(page).getByText(/Tu solicitud S-\w{6}/).last().innerText()).match(/S-\w{6}/)![0];

  // 7. El estudio la ve en la Bandeja con canal WhatsApp y el mismo número, deja una nota interna y responde.
  await web.goto("/admin/solicitudes?estado=activas&asignado=sin");
  await expect(web.getByText(new RegExp(`${code} · .*canal WhatsApp`)).first()).toBeVisible();
  await web.getByRole("link", { name: body }).first().click();
  await web.waitForURL(/\/admin\/solicitudes\/c/, { waitUntil: "commit" });
  await expect(web.getByText("constancia.pdf").first()).toBeVisible();
  await web.getByRole("radio", { name: "Nota interna (el cliente no la ve)" }).click();
  await web.getByLabel("Nota interna", { exact: true }).fill(`SECRETO-${id}`);
  await web.getByRole("button", { name: "Guardar nota interna" }).click();
  await expect(web.getByText("Nota interna guardada")).toBeVisible();
  await web.getByRole("radio", { name: "Respuesta al cliente" }).click();
  await web.getByLabel("Respuesta", { exact: true }).fill(`Te la mandamos hoy ${id}`);
  await web.getByRole("button", { name: "Enviar", exact: true }).click();
  await expect(web.getByText("Mensaje enviado.")).toBeVisible();
  await expect(web.getByText("Entregado en el simulador")).toBeVisible();

  // 8. Al chat llega el aviso; el cliente ve la respuesta y nunca la nota interna.
  await expect(conversation(page).getByText(new RegExp(`El estudio respondió tu solicitud ${code}`)).last()).toBeVisible({ timeout: 15_000 });
  await chat(page, "menu", /¿Qué necesitás\?/);
  await pick(page, "Mi estudio", /¿Qué necesitás\?/);
  await tap(page, "Ver mis solicitudes", /Solicitudes recientes de/);
  await pick(page, body.slice(0, 20), new RegExp(`Te la mandamos hoy ${id}`));
  await expect(conversation(page).getByText(`SECRETO-${id}`)).toHaveCount(0);

  // 9. Reiniciar (recargar) conserva la conversación: está en la base.
  // El número de prueba queda guardado en el navegador: al recargar sigue siendo el mismo.
  await page.reload();
  await lastReply(page, new RegExp(`Te la mandamos hoy ${id}`));
  await web.close();
});

test("opción vencida, evento duplicado, falla del servidor y modo sin botones", async ({ page }) => {
  // Sin sesión, el simulador manda a ingresar; desde la dashboard se abre con el acceso del menú.
  await page.context().clearCookies();
  await page.goto("/dev/whatsapp");
  await page.waitForURL(/\/login\?next=%2Fdev%2Fwhatsapp|\/login\?next=\/dev\/whatsapp/, { waitUntil: "commit" });
  await login(page, USERS.admin);
  const botLink = page.getByRole("link", { name: /Probar bot de WhatsApp \(DEMO\)/ }).first();
  await expect(botLink).toHaveAttribute("href", "/dev/whatsapp");
  await expect(botLink).toHaveAttribute("target", "_blank");
  await page.goto("/dev/whatsapp");
  await page.getByLabel("Quién escribe").selectOption("+5491155550001");
  // Ana tiene varios contribuyentes: elige uno desde la lista.
  await chat(page, "menu", /¿Qué contribuyente querés consultar\?|Estás consultando/);
  if (/¿Qué contribuyente querés consultar\?/.test(await page.locator('[data-dir="out"]').last().innerText())) {
    await pick(page, "Ana Gómez", /Ahora estás consultando Ana Gómez/);
  }
  await pick(page, "Mi cuenta", /Mi cuenta\. ¿Qué querés hacer\?/);
  // Una opción de un mensaje anterior (el menú) ya no está vigente: no hace nada y repite las opciones actuales.
  const menus = conversation(page).getByRole("button", { name: /^☰ Ver opciones/ });
  await act(
    page,
    async () => {
      await menus.nth((await menus.count()) - 2).click();
      await conversation(page).getByRole("button", { name: /^Facturación/ }).last().click();
    },
    /ya no está vigente/,
  );

  await page.getByText("Herramientas de prueba técnicas").click();
  await page.getByRole("button", { name: "Reenviar el último mensaje (duplicado)" }).click();
  await expect(page.getByText(/Evento duplicado: se descartó/)).toBeVisible();

  await chat(page, "menu", /¿Qué necesitás\?/);
  await page.getByLabel("Simular una falla del servidor").selectOption("antes");
  const beforeFail = await outCount(page);
  await conversation(page).getByRole("button", { name: /^☰/ }).last().click();
  await conversation(page).getByRole("button", { name: /^Mi resumen/ }).last().click();
  await expect(page.getByText(/El servidor falló \(simulado\)/)).toBeVisible();
  await newReply(page, beforeFail, /Estoy verificando si quedó registrado/);
  const beforeRetry = await outCount(page);
  await page.getByLabel("Simular una falla del servidor").selectOption("");
  await page.getByRole("button", { name: "Reintentar fallidos" }).click();
  await expect(page.getByText(/Reintentados: [1-9]/)).toBeVisible();
  await newReply(page, beforeRetry, /Mi resumen de Ana Gómez · /);

  // Cliente sin botones: las opciones se ven numeradas y responder con el número equivale a tocarlas.
  await page.getByLabel("Ver como un cliente sin botones (opciones numeradas)").check();
  await lastReply(page, /1\. Cambiar período/);
  await chat(page, "1", /¿Qué período querés ver\?/);
});

test("restablecer la demo: solo el administrador; vuelve a los datos de ejemplo", async ({ page }) => {
  // En la demo de Vercel no existe: cada copia del servidor tiene su base y no se pueden restablecer todas juntas.
  test.skip(process.env.E2E_VERCEL === "1", "solo en la compu");
  // Un cliente no ve el botón.
  await login(page, USERS.clienteA);
  await page.goto("/dev/whatsapp");
  await expect(page.getByRole("button", { name: "Restablecer demo (todos los datos)" })).toHaveCount(0);

  // El administrador lo usa: se borra lo creado y se cierran las sesiones.
  await login(page, USERS.admin);
  await page.goto("/dev/whatsapp");
  await page.getByText("Herramientas de prueba técnicas").click();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Restablecer demo (todos los datos)" }).click();
  await page.waitForURL(/\/login/, { timeout: 120_000, waitUntil: "commit" });
  await login(page, USERS.admin);
  await page.goto("/admin/solicitudes?estado=activas");
  await expect(page.getByText(/Necesito la constancia/)).toHaveCount(0);
});
