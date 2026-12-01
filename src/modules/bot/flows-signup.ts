import { prisma } from "@/lib/db";
import { ROLES } from "@/lib/constants";
import { publicDemoTools } from "@/lib/demo-tools";
import { cuitProblem, formatCuit, isValidCuit, normalizeCuit } from "@/lib/cuit";
import { todayAR } from "@/lib/dates";
import { formatPhone } from "@/lib/phone";
import type { CurrentUser } from "@/lib/auth";
import { ACTIVATION_HOURS, changePendingEmail, isPendingActivation, registerFromChannel, resendActivation } from "@/modules/auth/service";
import { TOKEN_TYPE } from "@/lib/constants";
import { requestAssociation } from "@/modules/access/service";
import { createBotInvite, linkNewAccount } from "./links";
import { rememberDemoAccount } from "@/lib/demo-accounts";
import { showWelcome } from "./flows-home";
import type { Ctx } from "./core";
import { monthName, T } from "./copy";
import { actions, on, textSteps } from "./registry";
import { arcaStartMonth, consultPadron, getPadronView, PADRON_STATUS, padronLines, type PadronView } from "@/modules/fiscal/padron";
import { parseStartDate, startDateProblem, withArcaMonth } from "@/modules/taxpayers/start-date";
import { formatDateAR } from "@/lib/dates";

// Alta de un cliente nuevo desde el chat: nombre y apellido, correo, CUIT, actividad y fecha de inicio.
// Al escribir el CUIT se valida el formato y se consulta la constancia en ARCA (ws_sr_constancia_inscripcion); el
// resultado queda en la ficha compartida (PadronCheck) que ven igual el bot y la web. Consultar un CUIT no da acceso a
// nada: si el CUIT ya es de otro cliente del estudio, no se muestran sus datos y el acceso lo aprueba el estudio.
// La fecha de inicio se pide completa; si ARCA informa el mes, solo el día. Se puede dejar para después (se pide
// antes de emitir la primera factura).
// Al confirmar (solo con el botón) se crea la cuenta, queda vinculado este número y se pide el acceso al CUIT,
// que el estudio aprueba o rechaza en Accesos. Nunca se pide la clave fiscal ni una contraseña: se da una contraseña
// temporal para entrar a la web, que vence y hay que cambiar al primer ingreso.

type Signup = {
  name?: string;
  email?: string;
  cuit?: string;
  activity?: string;
  start?: string;
  /** Se eligió cargar la fecha de inicio más tarde. */
  startLater?: boolean;
  /** Mes de inicio informado por ARCA (AAAA-MM), para pedir solo el día. */
  arcaMonth?: string | null;
  /** El CUIT ya es de un cliente del estudio: no se muestran datos de su ficha. */
  known?: boolean;
  editing?: boolean;
  lastPrompt?: string;
};
const data = (ctx: Ctx) => ctx.conv.data as Signup;
const inSignup = (ctx: Ctx) => ctx.conv.flow === "alta";
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const firstName = (name: string) => name.trim().split(/\s+/)[0];

/** Pasos que esperan texto durante el alta (la persona todavía no está vinculada). "g.desde" queda para las altas
 * que empezaron antes del cambio y estaban en ese paso. */
export const SIGNUP_STEPS = new Set(["g.nombre", "g.correo", "g.cuit", "g.actividad", "g.desde", "g.inicio"]);

on("g.registro", async (ctx) => {
  ctx.resetFlow();
  ctx.conv.flow = "alta";
  ctx.conv.data = { lastPrompt: "g.registro" } satisfies Signup;
  ctx.buttons(
    "Te creo la cuenta acá mismo. Te voy a pedir:\n• nombre y apellido\n• correo electrónico\n• CUIT\n• a qué te dedicás\n\nNunca te voy a pedir tu clave fiscal ni una contraseña.",
    [
      { title: "Empezar", a: "g.alta" },
      { title: "Prefiero la web", a: "g.web" },
      { title: T.cancel, a: "g.salir" },
    ],
  );
});

on("g.salir", async (ctx) => showWelcome(ctx));

/** Alternativa: crear la cuenta en la web y vincular después con un enlace. */
on("g.web", async (ctx) => {
  const study = await prisma.study.findFirst({ where: { acceptsSignups: true } });
  if (!study) throw new Error("No hay un estudio que acepte altas.");
  const { token } = await createBotInvite(study.id, ctx.address);
  ctx.resetFlow();
  ctx.say(T.registerSteps(ctx.origin, `${ctx.origin}/whatsapp/vincular?t=${token}`));
  ctx.buttons("Si preferís hacerlo por acá, también se puede.", [
    { title: "Crear cuenta por acá", a: "g.registro" },
    { title: T.guestHaveAccount, a: "g.tengo" },
  ]);
});

const cancel = { title: T.cancel, a: "g.salir" };

async function ask(ctx: Ctx, step: string, text: string) {
  data(ctx).lastPrompt = step;
  ctx.buttons(text, [cancel]);
  ctx.expect(step);
}
const askName = (ctx: Ctx) => ask(ctx, "g.nombre", "¿Cuál es tu nombre y apellido?");
const askEmail = (ctx: Ctx) => ask(ctx, "g.correo", "¿Cuál es tu correo electrónico? Lo usás para entrar a la web.");
const askCuit = (ctx: Ctx) => ask(ctx, "g.cuit", "¿Cuál es tu CUIT? (11 números, con o sin guiones)");
const askActivity = (ctx: Ctx) => ask(ctx, "g.actividad", "¿A qué te dedicás? Por ejemplo: diseño gráfico, clases particulares, venta de ropa.");

on("g.alta", async (ctx) => {
  if (!inSignup(ctx)) return actions["g.registro"](ctx);
  return askName(ctx);
});

/** Después de cada dato: si se estaba corrigiendo, vuelve al resumen; si no, el paso siguiente. */
async function next(ctx: Ctx, then: (ctx: Ctx) => Promise<void>) {
  ctx.conv.step = null;
  if (data(ctx).editing) {
    data(ctx).editing = false;
    return showSummary(ctx);
  }
  return then(ctx);
}

textSteps["g.nombre"] = async (ctx, text) => {
  const name = text.trim().replace(/\s+/g, " ");
  if (name.length < 3 || name.length > 80 || !name.includes(" ")) {
    ctx.say("Escribí tu nombre y apellido, por ejemplo: María López.");
    ctx.expect("g.nombre");
    return;
  }
  data(ctx).name = name;
  return next(ctx, askEmail);
};

textSteps["g.correo"] = async (ctx, text) => {
  const email = text.trim().toLowerCase();
  if (!EMAIL.test(email) || email.length > 120) {
    ctx.say("Ese correo no parece válido. Escribilo completo, por ejemplo: maria@gmail.com.");
    ctx.expect("g.correo");
    return;
  }
  data(ctx).email = email;
  return next(ctx, askCuit);
};

textSteps["g.cuit"] = async (ctx, text) => {
  const cuit = normalizeCuit(text);
  if (!isValidCuit(cuit)) {
    // No se consulta ningún padrón: solo el formato y el dígito verificador, igual que en la web.
    ctx.say(`Ese CUIT no es válido: ${cuitProblem(cuit)} Revisalo y escribilo de nuevo, o tocá Cancelar.`);
    ctx.expect("g.cuit");
    return;
  }
  const d = data(ctx);
  if (d.cuit !== cuit) {
    d.start = undefined;
    d.startLater = false;
  }
  d.cuit = cuit;
  ctx.conv.step = null;
  return verifyCuit(ctx);
};

/** Después del CUIT: si todavía falta la actividad se sigue con ella (aunque se haya llegado desde "Corregir"). */
async function afterCuit(ctx: Ctx) {
  const d = data(ctx);
  ctx.conv.step = null;
  if (!d.activity) {
    d.editing = false;
    return askActivity(ctx);
  }
  return next(ctx, askActivity);
}

async function signupStudy() {
  const study = await prisma.study.findFirst({ where: { acceptsSignups: true } });
  if (!study) throw new Error("No hay un estudio que acepte altas.");
  return study;
}

/** Consulta ARCA para el CUIT del alta y muestra el resultado (o solo que sigue el trámite si el CUIT ya es de otro cliente). */
async function verifyCuit(ctx: Ctx, force = false) {
  const d = data(ctx);
  if (!inSignup(ctx) || !d.cuit) return showWelcome(ctx);
  const study = await signupStudy();
  d.known = !!(await prisma.taxpayer.findUnique({ where: { studyId_cuit: { studyId: study.id, cuit: d.cuit } }, select: { id: true } }));
  const result = await consultPadron({ studyId: study.id, cuit: d.cuit, channel: "WHATSAPP", force, requestedFrom: ctx.address });
  if (!result.ok) {
    // Sin ARCA configurado en el servidor no hubo consulta: el alta sigue igual que antes.
    if (result.reason === "SIN_CONEXION") return afterCuit(ctx);
    if (result.reason === "LIMITE") {
      ctx.say("Ya se hicieron varias consultas a ARCA desde este número. Seguimos con el alta sin verificar: el estudio revisa tu inscripción.");
      return afterCuit(ctx);
    }
    ctx.say(result.message);
    return askCuit(ctx);
  }
  const view = result.view;
  d.arcaMonth = arcaStartMonth(view);
  const status = view.last?.status;
  // CUIT de otro cliente del estudio: no se muestra nada de su ficha (ni lo que dice ARCA).
  if (d.known) {
    d.arcaMonth = null;
    return afterCuit(ctx);
  }
  const lines = padronLines(view);
  if (status === PADRON_STATUS.VERIFICADO || status === PADRON_STATUS.INCOMPLETO) {
    ctx.say([`Consulté tu CUIT ${formatCuit(d.cuit)} en ARCA:`, ...lines].join("\n"));
    return afterCuit(ctx);
  }
  d.lastPrompt = "g.verificar";
  if (status === PADRON_STATUS.SIN_MONOTRIBUTO) {
    ctx.say([`Consulté tu CUIT ${formatCuit(d.cuit)} en ARCA:`, ...lines].join("\n"));
    ctx.buttons("ContadorIA está pensado para monotributistas. Si el CUIT es correcto, podés seguir igual y el estudio lo revisa.", [
      { title: "Seguir igual", a: "g.seguir" },
      { title: "Escribir otro CUIT", a: "g.fix", v: "cuit" },
      cancel,
    ]);
    return;
  }
  ctx.say(lines.join("\n"));
  ctx.buttons("Podés reintentar ahora o seguir con el alta: la verificación queda pendiente y se puede repetir después.", [
    { title: "Reintentar", a: "g.verificar" },
    { title: "Seguir", a: "g.seguir" },
    cancel,
  ]);
}
on("g.verificar", async (ctx) => verifyCuit(ctx, true));
on("g.seguir", async (ctx) => {
  if (!inSignup(ctx) || !data(ctx).cuit) return showWelcome(ctx);
  return afterCuit(ctx);
});

textSteps["g.actividad"] = async (ctx, text) => {
  const activity = text.trim().replace(/\s+/g, " ");
  if (activity.length < 2 || activity.length > 120) {
    ctx.say("Contame en pocas palabras a qué te dedicás (entre 2 y 120 caracteres).");
    ctx.expect("g.actividad");
    return;
  }
  data(ctx).activity = activity;
  return next(ctx, askStartIfMissing);
};

/** Fecha de inicio: completa, o solo el día si ARCA informó año y mes. Se puede dejar para después. */
async function askStart(ctx: Ctx) {
  const d = data(ctx);
  d.lastPrompt = "g.inicio";
  const text = d.arcaMonth
    ? `ARCA informa que empezaste tu actividad en ${monthName(d.arcaMonth)}, pero no dice el día. ¿Qué día fue? Escribí solo el número (1 a 31), tal como figura en tu constancia de inscripción.`
    : "¿Cuál es tu fecha de inicio de actividad? Está en tu constancia de inscripción de ARCA. Escribila así: 15/03/2022.";
  ctx.buttons(text, [{ title: "La cargo después", a: "g.inicio.despues" }, cancel]);
  ctx.expect("g.inicio");
}
async function askStartIfMissing(ctx: Ctx) {
  const d = data(ctx);
  if (d.start || d.startLater) return showSummary(ctx);
  return askStart(ctx);
}

textSteps["g.inicio"] = async (ctx, text) => {
  const d = data(ctx);
  const value = parseStartDate(withArcaMonth(text, d.arcaMonth ?? null));
  const problem = startDateProblem(value);
  if (problem) {
    ctx.say(d.arcaMonth && /^\d{1,2}$/.test(text.trim()) ? `Ese día no existe en ${monthName(d.arcaMonth)} o es futuro. Probá de nuevo.` : problem);
    ctx.expect("g.inicio");
    return;
  }
  d.start = value!;
  d.startLater = false;
  return next(ctx, showSummary);
};
on("g.inicio.despues", async (ctx) => {
  if (!inSignup(ctx)) return showWelcome(ctx);
  ctx.conv.step = null;
  data(ctx).startLater = true;
  data(ctx).start = undefined;
  return next(ctx, showSummary);
});

// Compatibilidad: una alta empezada antes de un cambio que quedó esperando "desde cuándo facturás" (mes/año). Ya no
// se supone el día 1: se pide la fecha completa (o se deja para después).
textSteps["g.desde"] = async (ctx) => {
  ctx.conv.step = null;
  return askStart(ctx);
};

async function showSummary(ctx: Ctx) {
  const d = data(ctx);
  if (!inSignup(ctx) || !d.name || !d.email || !d.cuit || !d.activity) return showWelcome(ctx);
  if (!d.start && !d.startLater) return askStart(ctx);
  d.lastPrompt = "g.resumen";
  const since = `\n• Inicio de actividad: ${d.start ? formatDateAR(d.start) : "la cargás después (se pide antes de emitir la primera factura)"}`;
  ctx.say(
    `Revisá tus datos:\n• Nombre: ${d.name}\n• Correo: ${d.email}\n• CUIT: ${formatCuit(d.cuit)}\n• Actividad: ${d.activity}${since}\n\nAl confirmar creamos tu cuenta y vinculamos este WhatsApp.`,
  );
  ctx.buttons("¿Creamos la cuenta?", [
    { title: "Crear mi cuenta", a: "g.crear" },
    { title: "Corregir", a: "g.corregir" },
    cancel,
  ]);
}
on("g.resumen", async (ctx) => showSummary(ctx));

on("g.corregir", async (ctx) => {
  if (!inSignup(ctx)) return showWelcome(ctx);
  ctx.list("¿Qué dato querés corregir?", "Elegir", [
    { title: "Nombre", a: "g.fix", v: "nombre" },
    { title: "Correo", a: "g.fix", v: "correo" },
    { title: "CUIT", a: "g.fix", v: "cuit" },
    { title: "Actividad", a: "g.fix", v: "actividad" },
    { title: "Inicio de actividad", a: "g.fix", v: "inicio" },
    { title: "Volver al resumen", a: "g.resumen" },
  ]);
});
on("g.fix", async (ctx, v) => {
  if (!inSignup(ctx)) return showWelcome(ctx);
  data(ctx).editing = true;
  if (v === "nombre") return askName(ctx);
  if (v === "correo") return askEmail(ctx);
  if (v === "cuit") return askCuit(ctx);
  if (v === "actividad") return askActivity(ctx);
  if (v === "inicio") return askStart(ctx);
  data(ctx).editing = false;
  return showSummary(ctx);
});

/** Confirmación: crea la cuenta, vincula el número y pide el acceso al CUIT. */
on("g.crear", async (ctx) => {
  const d = data(ctx);
  if (!inSignup(ctx) || !d.name || !d.email || !d.cuit || !d.activity) return showWelcome(ctx);
  const created = await registerFromChannel({ name: d.name, email: d.email, phone: formatPhone(ctx.address) }, ctx.origin);
  if (!created.ok) {
    if (created.reason === "EMAIL_EN_USO") {
      ctx.say(
        "No pudimos crear la cuenta con ese correo. Si ya tenés una cuenta, tocá Ya tengo cuenta para vincular este WhatsApp. Si no, probá con otro correo.",
      );
      ctx.buttons("¿Qué hacemos?", [
        { title: "Usar otro correo", a: "g.fix", v: "correo" },
        { title: T.guestHaveAccount, a: "g.tengo" },
        cancel,
      ]);
      return;
    }
    ctx.resetFlow();
    ctx.say(created.message);
    return showWelcome(ctx);
  }

  const linked = await linkNewAccount(created.userId, ctx.address);
  const user = await prisma.user.findUniqueOrThrow({ where: { id: created.userId }, include: { study: true } });
  const current: CurrentUser = { id: user.id, studyId: user.studyId, studyName: user.study.name, email: user.email, name: user.name, role: ROLES.CLIENTE };
  const association = await requestAssociation(current, { cuit: d.cuit, name: d.name, activity: d.activity, category: "", startDate: d.start });
  await rememberDemoAccount(created.userId);
  // Lo mismo que muestra la ficha de la web (misma fila de PadronCheck), solo si ya tiene acceso al CUIT.
  const arca: PadronView | null = association.ok && association.approved ? await getPadronView(user.studyId, d.cuit) : null;

  ctx.resetFlow();
  ctx.say(
    [
      `¡Listo, ${firstName(d.name)}! Creamos tu cuenta${linked.ok ? " y vinculamos este WhatsApp" : ""}.`,
      !association.ok
        ? `No pudimos registrar el CUIT: ${association.message} Podés cargarlo desde la web (Mi perfil).`
        : association.approved
          ? `Ya tenés acceso a tu panel con el CUIT ${formatCuit(d.cuit)}. El estudio recibió el aviso de tu alta y va a ir cargando tu información.`
          : `Ese CUIT ya está registrado en el estudio: por seguridad, el acceso lo confirma el estudio. Te aviso por acá cuando lo apruebe.`,
      ...(arca ? ["", "Tu situación en ARCA:", ...padronLines(arca)] : []),
      "",
      ...activationSteps(d.email),
      ...(publicDemoTools() ? [`(Demo: los correos no salen; se ven en ${ctx.origin}/dev/correos)`] : []),
    ].join("\n"),
  );
  if (linked.ok) ctx.contactCard();
  ctx.buttons("¿No te llegó o el correo está mal?", [
    association.ok && association.approved ? { title: T.menuButton, a: "menu" } : { title: T.pendingStatus, a: "p.estado" },
    { title: "Reenviar correo", a: "c.activar.reenviar" },
    { title: "Corregir correo", a: "c.activar.correo" },
  ]);
});

/** Los pasos para activar la cuenta (mismo texto al terminar el alta, al reenviar y al corregir). */
function activationSteps(email: string) {
  return [
    `Te mandamos un correo a ${email} con el botón *Activar mi cuenta*.`,
    "1. Abrilo desde el celular y tocá el botón.",
    "2. Elegí tu contraseña.",
    "3. Listo: entrás directo a tu panel.",
    `El botón sirve una sola vez y vence en ${ACTIVATION_HOURS} horas. Si no lo ves, revisá Spam o Promociones.`,
  ];
}

/** Entrar a la web: con contraseña propia, cómo ingresar; si todavía no activó la cuenta, el correo de activación. */
on(
  "c.clave",
  async (ctx) => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: ctx.user.id } });
    if (!user.mustChangePassword) {
      ctx.say(
        `Para entrar a la web usá tu correo (${user.email}) y tu contraseña: ${ctx.origin}/login\nSi no la recordás, en la web tocá ¿Olvidaste tu contraseña? y te mandamos un enlace al correo. Por seguridad no doy contraseñas por acá.`,
      );
      ctx.buttons("¿Algo más?", [{ title: T.menu, a: "menu" }]);
      return;
    }
    // Sin activar (o con una contraseña temporal vieja): se entra con el correo de activación.
    ctx.say(
      isPendingActivation(user)
        ? activationSteps(user.email).join("\n")
        : `Para elegir tu contraseña te mando un correo a ${user.email} con el botón *Activar mi cuenta*. (Si tenés una contraseña temporal que te dio el estudio, también sirve en ${ctx.origin}/login.)`,
    );
    ctx.buttons("¿Qué hacemos?", [
      { title: isPendingActivation(user) ? "Reenviar correo" : "Mandame el correo", a: "c.activar.reenviar" },
      { title: "Corregir correo", a: "c.activar.correo" },
      { title: T.menu, a: "menu" },
    ]);
  },
  { noTaxpayer: true },
);
// Botones de mensajes viejos ("Generar otra"): ya no se dan contraseñas por chat.
on("c.clave.nueva", async (ctx) => actions["c.clave"](ctx), { noTaxpayer: true });
on("c.clave.ok", async (ctx) => actions["c.clave"](ctx), { noTaxpayer: true });

/** Hasta 3 correos de activación cada 10 minutos por cuenta (cuenta en la base, sobrevive a reinicios). */
async function tooManyActivationMails(userId: string) {
  const since = new Date(Date.now() - 10 * 60_000);
  return (await prisma.authToken.count({ where: { userId, type: TOKEN_TYPE.ACTIVAR_CUENTA, createdAt: { gte: since } } })) >= 3;
}

on(
  "c.activar.reenviar",
  async (ctx) => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: ctx.user.id } });
    if (!user.mustChangePassword) return actions["c.clave"](ctx);
    if (await tooManyActivationMails(user.id)) {
      ctx.say("Ya te mandamos varios correos hace poco. Esperá unos minutos y revisá Spam o Promociones. Si la dirección está mal, corregila.");
    } else {
      // Una cuenta con contraseña temporal del estudio también puede activarse por correo (pasa a "sin activar").
      if (!isPendingActivation(user)) await prisma.user.update({ where: { id: user.id }, data: { tempPasswordExpiresAt: null } });
      const sent = await resendActivation(user.id, ctx.origin);
      await rememberDemoAccount(user.id, true);
      ctx.say(sent.ok ? ["Listo, te lo reenvié. El enlace anterior ya no sirve.", ...activationSteps(sent.email)].join("\n") : sent.message);
    }
    ctx.buttons("¿Algo más?", [
      { title: "Corregir correo", a: "c.activar.correo" },
      { title: T.menu, a: "menu" },
    ]);
  },
  { noTaxpayer: true },
);

on(
  "c.activar.correo",
  async (ctx) => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: ctx.user.id } });
    if (!user.mustChangePassword) return actions["c.clave"](ctx);
    ctx.buttons(`Ahora el correo es ${user.email}. Escribí el correo correcto y te mando ahí el botón para activar la cuenta.`, [{ title: T.cancel, a: "menu" }]);
    ctx.expect("c.correo");
  },
  { noTaxpayer: true },
);

textSteps["c.correo"] = async (ctx, text) => {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: ctx.user.id } });
  if (!user.mustChangePassword) return actions["c.clave"](ctx);
  if (await tooManyActivationMails(user.id)) {
    ctx.say("Ya te mandamos varios correos hace poco. Esperá unos minutos y probá de nuevo.");
    ctx.buttons("¿Algo más?", [{ title: T.menu, a: "menu" }]);
    return;
  }
  if (!isPendingActivation(user)) await prisma.user.update({ where: { id: user.id }, data: { tempPasswordExpiresAt: null } });
  const result = await changePendingEmail(user.id, text, ctx.origin);
  if (!result.ok) {
    ctx.say(`${result.message} Escribilo de nuevo o tocá Cancelar.`);
    ctx.buttons("Escribí el correo correcto.", [{ title: T.cancel, a: "menu" }]);
    ctx.expect("c.correo");
    return;
  }
  await rememberDemoAccount(user.id, true);
  ctx.conv.step = null;
  ctx.say(["Listo, actualicé tu correo. El enlace anterior ya no sirve.", ...activationSteps(result.email)].join("\n"));
  ctx.buttons("¿Algo más?", [
    { title: "Reenviar correo", a: "c.activar.reenviar" },
    { title: T.menu, a: "menu" },
  ]);
};
