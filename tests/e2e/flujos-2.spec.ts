import { expect, test, type Page } from "@playwright/test";
import { USERS, expectHealthyPage, login, trackErrors } from "./helpers";

// Más recorridos: asociación por CUIT con aprobación del estudio, revocación y suspensión,
// recuperación de contraseña, perfil, escalas, casos del facturador y conciliación con Movimientos.

const uid = () => Date.now().toString(36).slice(-5);

/** CUIT ficticio con dígito verificador válido (prefijo 20). */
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

async function register(page: Page, email: string, password: string, name: string) {
  await page.goto("/registro");
  await page.getByLabel("Nombre y apellido").fill(name);
  await page.getByLabel(/^(Correo electrónico|Correo, CUIT o DNI)$/).fill(email);
  await page.getByLabel("Teléfono").fill("+54 11 5555-0000");
  await page.getByLabel("Contraseña", { exact: true }).fill(password);
  await page.getByLabel("Repetí la contraseña").fill(password);
  await page.getByRole("button", { name: "Crear cuenta" }).click();
  await expect(page.getByText(/También te enviamos un enlace/)).toBeVisible();
  await page.goto("/dev/correos");
  const href = await page.locator(`a[href*="/verificar?token="]`).first().getAttribute("href");
  await page.goto(href!);
  await page.getByRole("button", { name: "Confirmar mi correo" }).click();
  await expect(page.getByText("Tu correo quedó confirmado")).toBeVisible();
}

test("asociación por CUIT nuevo: acceso inmediato, aviso al estudio, revocación y suspensión", async ({ page }) => {
  const errors = trackErrors(page);
  const id = uid();
  const email = `asoc.${id}@ejemplo.com`;
  const name = `Contribuyente E2E ${id}`;
  const cuit = fakeCuit();
  await register(page, email, "Prueba1234!", `Usuario ${id}`);

  // CUIT que el estudio no tiene: el cliente lo ve al instante, sin esperar la aprobación.
  // Cambia de cuenta sin borrar cookies, como una persona (en la demo de Vercel los datos viajan en ellas).
  await switchTo(page, email, "Prueba1234!");
  await page.goto("/perfil?pestana=cuit");
  await page.locator("#as-cuit").fill(cuit);
  await page.locator("#as-name").fill(name);
  await page.locator("#as-activity").fill("Pruebas automáticas");
  await page.locator("#as-startDate").fill("2022-03-01");
  await page.getByRole("button", { name: "Enviar solicitud" }).click();
  await expect(page.getByText(/ya podés ver a .* en tu panel/)).toBeVisible();
  // El formulario queda vacío para otra solicitud.
  await expect(page.locator("#as-cuit")).toHaveValue("");
  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(name);

  // El estudio ve el alta en "Clientes nuevos".
  await switchTo(page, USERS.admin, "Demo1234!");
  await page.goto("/admin/accesos");
  await expect(page.getByRole("heading", { name: /Clientes nuevos/ })).toBeVisible();
  await expect(page.getByText(new RegExp(`${name} · CUIT`)).first()).toBeVisible();

  // El estudio revoca el acceso: el cliente deja de verlo.
  await switchTo(page, USERS.admin, "Demo1234!");
  await page.goto("/admin/accesos");
  const access = page.locator("li", { hasText: email }).filter({ has: page.getByRole("button", { name: "Revocar" }) });
  await access.getByRole("textbox").fill("Prueba de revocación E2E");
  await access.getByRole("button", { name: "Revocar" }).click();
  await expect(page.getByText(/Acceso revocado/)).toBeVisible();
  await expect(page.locator("li", { hasText: email }).filter({ has: page.getByRole("button", { name: "Revocar" }) })).toHaveCount(0);
  await switchTo(page, email, "Prueba1234!");
  await expect(page.getByText(name)).toHaveCount(0);

  // El estudio suspende al usuario: ya no puede ingresar.
  await switchTo(page, USERS.admin, "Demo1234!");
  await page.goto("/admin/accesos");
  await page.locator("li", { hasText: email }).getByRole("button", { name: "Suspender" }).click();
  await expect(page.locator("li", { hasText: email }).getByRole("button", { name: "Reactivar" })).toBeVisible();
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel(/^(Correo electrónico|Correo, CUIT o DNI)$/).fill(email);
  await page.getByLabel("Contraseña").fill("Prueba1234!");
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByRole("alert").filter({ hasText: /./ }).first()).toBeVisible();
  await expectHealthyPage(page, "asociación");
  expect(errors).toEqual([]);
});

test("recuperar la contraseña y editar el perfil", async ({ page }) => {
  const errors = trackErrors(page);
  const id = uid();
  const email = `recupero.${id}@ejemplo.com`;
  await register(page, email, "Original123!", `Usuario ${id}`);

  await page.goto("/recuperar");
  await page.getByLabel(/^(Correo electrónico|Correo, CUIT o DNI)$/).fill(email);
  await page.getByRole("button", { name: /Enviar/ }).click();
  // El subtítulo de la pantalla ya dice "Te enviamos un enlace": se espera el mensaje de confirmación.
  await expect(page.getByText(/Si el correo tiene una cuenta/)).toBeVisible();
  await page.goto("/dev/correos");
  const href = await page.locator(`a[href*="/restablecer?token="]`).first().getAttribute("href");
  await page.goto(href!);
  await page.getByLabel("Contraseña nueva", { exact: true }).fill("Nueva12345!");
  await page.getByLabel("Repetí la contraseña").fill("Nueva12345!");
  await page.getByRole("button", { name: /Guardar|Cambiar/ }).click();
  await expect(page.getByText("Listo, tu contraseña cambió").first()).toBeVisible();
  // El enlace sirve una sola vez: al volver a abrirlo ya no muestra el formulario.
  await page.goto(href!);
  await expect(page.getByText(/no es válido|venció|ya se usó/i).first()).toBeVisible();
  await expect(page.getByLabel("Contraseña nueva", { exact: true })).toHaveCount(0);

  // Ingresa con la nueva desde la pantalla a la que lo llevó el cambio (sin borrar cookies, como una persona).
  await page.goto("/login");
  await page.getByLabel(/^(Correo electrónico|Correo, CUIT o DNI)$/).fill(email);
  await page.getByLabel("Contraseña").fill("Nueva12345!");
  await page.getByRole("button", { name: "Ingresar" }).click();
  await page.waitForURL(/\/dashboard/, { waitUntil: "commit" });
  await page.goto("/perfil?pestana=datos");
  await page.getByLabel("Nombre y apellido").fill(`Nombre Editado ${id}`);
  await page.getByRole("button", { name: "Guardar datos" }).click();
  await expect(page.getByRole("status").filter({ hasText: /guardad|actualizad/i }).first()).toBeVisible();
  await expect(page.getByLabel("Nombre y apellido")).toHaveValue(`Nombre Editado ${id}`);

  await page.getByLabel("Contraseña actual").fill("incorrecta");
  await page.getByLabel("Contraseña nueva", { exact: true }).fill("Otra12345!");
  await page.getByLabel("Repetí la contraseña nueva").fill("Otra12345!");
  await page.getByRole("button", { name: "Cambiar contraseña" }).click();
  await expect(page.getByText(/actual no es correcta|no coincide/i).first()).toBeVisible();
  await expectHealthyPage(page, "perfil");
  expect(errors).toEqual([]);
});

/** Cambia de cuenta como una persona, sin borrar cookies (en la demo de Vercel las cuentas nuevas viajan en ellas). */
/** signInAs y espera el panel. */
async function switchTo(page: Page, email: string, password: string) {
  await signInAs(page, email, password);
  await page.waitForURL(/\/(dashboard|perfil|admin)/, { waitUntil: "commit" });
}

async function signInAs(page: Page, email: string, password: string) {
  await page.goto("/login");
  const other = page.getByRole("button", { name: /Cerrar sesión y entrar con otra cuenta/ });
  if (await other.isVisible()) {
    await other.click();
    await page.waitForURL(/\/login$/, { waitUntil: "commit" });
  }
  await page.getByLabel(/^(Correo electrónico|Correo, CUIT o DNI)$/).fill(email);
  await page.getByLabel("Contraseña").fill(password);
  await page.getByRole("button", { name: "Ingresar" }).click();
}

test("el estudio blanquea la contraseña de un cliente y el cliente entra con la temporal", async ({ page }) => {
  const errors = trackErrors(page);
  const id = uid();
  const email = `blanqueo.${id}@ejemplo.com`;
  const name = `Usuario Blanqueo ${id}`;
  await register(page, email, "Original123!", name);

  await signInAs(page, USERS.admin, "Demo1234!");
  await page.waitForURL(/\/admin/, { waitUntil: "commit" });
  await page.goto("/admin/accesos");
  const row = page.locator("li", { hasText: email });
  page.once("dialog", (d) => d.accept());
  await row.getByRole("button", { name: "Blanquear clave" }).click();
  const box = row.getByRole("status").filter({ hasText: /Contraseña de .* blanqueada/ });
  await expect(box).toBeVisible();
  const temp = (await box.locator("p.font-mono").innerText()).trim();
  expect(temp).toMatch(/^[A-Za-z0-9]{12}$/);

  // La anterior ya no sirve; con la temporal entra y tiene que elegir otra.
  await signInAs(page, email, "Original123!");
  await expect(page.getByRole("alert").filter({ hasText: /./ }).first()).toBeVisible();
  await page.getByLabel("Contraseña").fill(temp);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await page.waitForURL(/\/perfil\?.*clave=temporal/, { waitUntil: "commit" });
  await page.getByLabel("Contraseña actual").fill(temp);
  await page.getByLabel("Contraseña nueva", { exact: true }).fill("Elegida2026!");
  await page.getByLabel("Repetí la contraseña nueva").fill("Elegida2026!");
  await page.getByRole("button", { name: "Cambiar contraseña" }).click();
  await expect(page.getByText("Contraseña actualizada.")).toBeVisible();
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/dashboard/);
  await expectHealthyPage(page, "blanqueo");
  expect(errors).toEqual([]);
});

test("escalas: no se superponen y una nueva cierra la vigente", async ({ page }) => {
  const errors = trackErrors(page);
  await login(page, USERS.admin);
  await page.goto("/admin/escalas");
  const year = new Date().getFullYear();

  // Superpuesta con la vigente: no se guarda.
  await page.locator("#name").fill("Escala superpuesta E2E");
  await page.locator("#source").fill("Prueba automática");
  await page.locator("#validFrom").fill(`${year}-03-01`);
  await page.locator("#validTo").fill(`${year}-04-01`);
  await page.locator("#limit-A").fill("1000");
  await page.locator("#limit-B").fill("2000");
  await page.getByRole("button", { name: "Crear versión" }).click();
  await expect(page.getByText(/superpone/i).first()).toBeVisible();
  // Lo cargado no se pierde con el error.
  await expect(page.locator("#name")).toHaveValue("Escala superpuesta E2E");

  // Una versión futura sin fin: cierra la vigente el día anterior.
  const future = year + 5;
  await page.locator("#name").fill(`Escala ${future} E2E`);
  await page.locator("#validFrom").fill(`${future}-01-01`);
  await page.locator("#validTo").fill("");
  await page.getByRole("button", { name: "Crear versión" }).click();
  await page.waitForURL(/\/admin\/escalas\/c.*creada=1/, { waitUntil: "commit" });
  await page.goto("/admin/escalas");
  await expect(page.getByText(`31/12/${future - 1}`).first()).toBeVisible();
  await expectHealthyPage(page, "escalas");
  expect(errors).toEqual([]);
});

test("facturador: rechazo simulado, borrador a partir de otra y eliminar borrador", async ({ page }) => {
  const errors = trackErrors(page);
  const concept = `Rechazo E2E ${uid()}`;
  await login(page, USERS.clienteA);
  await page.goto("/facturas/nueva");
  await page.getByLabel("Uno guardado").check();
  await page.getByLabel("Receptor", { exact: true }).selectOption({ index: 1 });
  await page.locator("#d-1").fill(concept);
  await page.getByLabel("Precio unitario").fill("1000");
  await page.getByRole("button", { name: "Guardar borrador y revisar" }).click();
  await page.waitForURL(/\/facturas\/c/, { waitUntil: "commit" });

  await page.getByLabel(/Simular un rechazo/).check();
  await page.getByRole("button", { name: "Confirmar emisión simulada" }).click();
  await expect(page.getByText("Rechazada").first()).toBeVisible();

  await page.getByRole("button", { name: "Crear borrador a partir de esta" }).click();
  await page.waitForURL(/\/facturas\/c.*\/editar|\/facturas\/c/, { waitUntil: "commit" });
  await expect(page.locator("#d-1")).toHaveValue(concept);
  await page.getByRole("button", { name: "Guardar borrador y revisar" }).click();
  await page.waitForURL(/\/facturas\/c[^/]*$/, { waitUntil: "commit" });

  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Eliminar borrador" }).click();
  await page.waitForURL(/\/facturas(\?|$)/, { waitUntil: "commit" });
  await expectHealthyPage(page, "facturador");
  expect(errors).toEqual([]);
});

test("cada total del tablero coincide con sus movimientos", async ({ page }) => {
  await login(page, USERS.clienteA);
  for (const label of ["Mes", "Semestre", "Año", "Últimos 12 meses"]) {
    await page.goto("/dashboard");
    const card = page.locator("section", { has: page.getByRole("heading", { name: label, exact: true }) });
    const total = (await card.locator("p.text-2xl, p.text-3xl").first().innerText()).trim();
    await card.getByRole("link", { name: /Ver \d+ comprobantes?/ }).click();
    await page.waitForURL(/\/dashboard\/movimientos/, { waitUntil: "commit" });
    await expect(page.locator("tfoot").getByText(total)).toBeVisible();
  }
});

test("cliente nuevo sin fecha de inicio: la carga en su panel, ve su configuración y pide ayuda (el estudio la ve una sola vez)", async ({ page }) => {
  const errors = trackErrors(page);
  const id = uid();
  const email = `mejoras.${id}@ejemplo.com`;
  const name = `Contribuyente Mejoras ${id}`;
  await register(page, email, "Prueba1234!", `Usuario ${id}`);
  await signInAs(page, email, "Prueba1234!");
  await page.waitForURL(/\/dashboard/, { waitUntil: "commit" });
  await page.goto("/perfil?pestana=cuit");
  // La asociación ya no exige la fecha de inicio.
  await page.locator("#as-cuit").fill(fakeCuit());
  await page.locator("#as-name").fill(name);
  await page.locator("#as-activity").fill("Pruebas");
  await page.getByRole("button", { name: "Enviar solicitud" }).click();
  await expect(page.getByText(/ya podés ver a .* en tu panel/)).toBeVisible();

  // Configuración: estado real y próximo paso; ARCA nunca figura como lista.
  await page.goto("/perfil");
  const setup = page.locator("section, div", { has: page.getByRole("heading", { name: "Tu configuración" }) }).first();
  await expect(setup.getByText(/Próximo paso:/)).toBeVisible();
  await expect(setup.getByText("Conexión con ARCA", { exact: true })).toBeVisible();
  await expect(setup.getByText("Todavía no disponible", { exact: true })).toBeVisible();

  // Panel: falta la fecha de inicio, se carga ahí y el aviso desaparece.
  await page.goto("/dashboard");
  await expect(page.getByText("Falta la fecha de inicio de actividad")).toBeVisible();
  await page.getByLabel("Fecha de inicio de actividad").fill("2023-03-15");
  await page.getByRole("button", { name: "Guardar fecha" }).click();
  await expect(page.getByText("Fecha de inicio guardada")).toBeVisible();
  await expect(page.getByText(/Inicio de actividad: 15\/03\/2023/)).toBeVisible();
  await page.goto("/dashboard");
  await expect(page.getByText("Falta la fecha de inicio de actividad")).toHaveCount(0);

  // Pedido de ayuda: confirma la recepción sin prometer horario; después muestra el pedido abierto.
  await page.goto("/perfil");
  await page.getByLabel("¿Con qué necesitás ayuda?").selectOption("WEB");
  await page.getByRole("button", { name: "Solicitar una llamada" }).click();
  await expect(page.getByText(/Recibimos tu pedido de ayuda/)).toBeVisible();
  await page.goto("/perfil");
  await expect(page.getByText(/Recibimos tu pedido de ayuda \(S-/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Solicitar una llamada" })).toHaveCount(0);

  await signInAs(page, USERS.admin, "Demo1234!");
  await page.waitForURL(/\/admin/, { waitUntil: "commit" });
  await page.goto("/admin/solicitudes");
  // La Bandeja tiene una lista (celular) y una tabla (pantalla grande): se cuenta en la lista.
  await expect(page.locator("li", { hasText: name }).filter({ hasText: "Pide una llamada: Entrar a la web" })).toHaveCount(1);
  await expectHealthyPage(page, "configuración");
  expect(errors).toEqual([]);
});

test("receptor nuevo en la web: CUIT primero, razón social y alias separados, sin duplicar", async ({ page }) => {
  const errors = trackErrors(page);
  const cuit = fakeCuit();
  const legal = `Razón Social E2E ${uid()}`;
  const alias = `Alias E2E ${uid()}`;
  await login(page, USERS.clienteA);
  for (let i = 0; i < 2; i++) {
    await page.goto("/facturas/nueva");
    await page.getByLabel("Uno nuevo").check();
    // El documento va primero en el formulario.
    const order = await page.evaluate(() =>
      ["docNumber", "recipientName", "recipientAlias"].map((id) => document.getElementById(id)!.getBoundingClientRect().top),
    );
    expect(order[0]).toBeLessThan(order[1]);
    expect(order[1]).toBeLessThan(order[2]);
    await expect(page.getByText(/La consulta automática de la razón social en ARCA todavía no está conectada/)).toBeVisible();
    await page.locator("#docNumber").fill(cuit);
    await page.getByLabel("Razón social").fill(legal);
    await page.getByLabel("Condición frente al IVA").selectOption("RESPONSABLE_INSCRIPTO");
    await page.getByLabel(/Guardar este receptor/).check();
    await page.getByLabel("Nombre para guardarlo (opcional)").fill(alias);
    await page.locator("#d-1").fill("Servicio E2E");
    await page.getByLabel("Precio unitario").fill("1000");
    await page.getByRole("button", { name: "Guardar borrador y revisar" }).click();
    await page.waitForURL(/\/facturas\/c/, { waitUntil: "commit" });
    // En el comprobante va la razón social, no el alias.
    await expect(page.getByText(legal).first()).toBeVisible();
  }
  await page.goto("/facturas/nueva");
  await page.getByLabel("Uno guardado").check();
  const options = await page.getByLabel("Receptor", { exact: true }).locator("option").allInnerTexts();
  expect(options.filter((o) => o.includes(`${alias} (${legal})`))).toHaveLength(1);
  expect(errors).toEqual([]);
});
