import { formatARS, parseAmountToCents } from "@/lib/money";
import { isCreditNote, signedInvoiceCents } from "@/modules/billing/kinds";
import { formatDateAR, formatDateTimeAR, todayAR } from "@/lib/dates";
import { COUNTED_INVOICE_STATUSES, DOC_CATEGORY_LABEL } from "@/lib/constants";
import { computeMargin, getDashboardData, getInvoices, resolveCutDate, type MarginInfo } from "@/modules/dashboard/metrics";
import { debtStateText, getDebtSummary } from "@/modules/fiscal/obligations";
import { formatBytes, getAuthorizedDocument, listDocuments } from "@/modules/documents/service";
import { listRequestsForUser } from "@/modules/requests/service";
import { activeTaxpayer, chooseTaxpayer, showMenu } from "./flows-home";
import { paginate, type Ctx } from "./core";
import { monthName, T } from "./copy";
import { evaluationLines, limitHeadline, limitPeriod, limitText } from "@/modules/dashboard/limit-text";
import { actions, on, textSteps } from "./registry";
import { docRequestRows } from "./flows-ops";
import { billingDetail, billingHeadline, CATEGORY_NOT_SET, DUE_NO_DATA } from "@/modules/dashboard/period-text";
import { getPadronView, PADRON_STATUS, padronEnabled, padronLines, refreshTaxpayerPadron } from "@/modules/fiscal/padron";

// Consultas: Mi resumen, Categoría y límites, Deudas y vencimientos, Ver documentos.
// Mismos servicios que el tablero: los importes coinciden con la web para el mismo contribuyente y período.

const LEVEL: Record<string, string> = {
  NORMAL: "normal",
  PREVENTIVO: "preventivo (más del 80 % del límite)",
  PROXIMO: "próximo al límite (más del 95 %)",
  SUPERADO: "superado",
};
const percent = (tenths: number) => `${(tenths / 10).toLocaleString("es-AR", { maximumFractionDigits: 1 })} %`;

/** Contribuyente activo o, si hay varios sin elegir, pedirlo y volver a esta acción. */
async function needTaxpayer(ctx: Ctx, action: string) {
  const tp = await activeTaxpayer(ctx);
  if (!tp) await chooseTaxpayer(ctx, action);
  return tp;
}

// Mismo texto que la web (src/modules/dashboard/limit-text.ts): antes decía "margen", que confundía.
function marginLine(m: MarginInfo) {
  return limitText(m);
}

/** Cómo queda respecto del límite, en pocas palabras (para comparar en la simulación). */
function limitShort(m: Extract<MarginInfo, { available: true }>) {
  const state =
    m.marginCents > 0n
      ? `te quedan ${formatARS(m.marginCents)} hasta el límite`
      : m.marginCents === 0n
        ? "justo en el límite"
        : `superás el límite por ${formatARS(-m.marginCents)}`;
  return `${state} (${percent(m.percentTenths)} del límite, ${LEVEL[m.level] ?? m.level})`;
}

function ymOffset(delta: number) {
  const [y, m] = todayAR().split("-").map(Number);
  const index = y * 12 + (m - 1) + delta;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

// ───────────── Mi resumen ─────────────

// Mi resumen abre directo el mes actual (fecha de Argentina). "Cambiar período" ofrece los mismos períodos que antes.
on("m.resumen", async (ctx) => actions["r.ver"](ctx, "mes"), { readOnly: true });

on(
  "r.periodos",
  async (ctx) => {
    const tp = await needTaxpayer(ctx, "r.periodos");
    if (!tp) return;
    ctx.list(`Mi resumen de ${tp.name}. ¿Qué período querés ver?`, "Elegir período", [
      { title: "Este mes", desc: monthName(ymOffset(0)), a: "r.ver", v: "mes" },
      { title: "Mes anterior", desc: monthName(ymOffset(-1)), a: "r.ver", v: ymOffset(-1) },
      { title: "Este año", desc: `Enero a hoy de ${todayAR().slice(0, 4)}`, a: "r.ver", v: "anio" },
      { title: "Otro mes", desc: "Elegir un mes", a: "r.otro", v: "0" },
      { title: T.menu, a: "menu" },
    ]);
  },
  { readOnly: true },
);

on("r.otro", async (ctx, v) => {
  const page = Number(v ?? 0);
  const months = Array.from({ length: 22 }, (_, i) => ymOffset(-(i + 2))); // de hace 2 meses hasta 23 meses atrás
  const { slice, hasMore } = paginate(months, page);
  ctx.list(
    "¿Qué mes querés ver?",
    "Elegir mes",
    [
      ...slice.map((ym) => ({ title: monthName(ym), a: "r.ver", v: ym })),
      ...(hasMore ? [{ title: "Meses anteriores", a: "r.otro", v: String(page + 1) }] : []),
      { title: T.back, a: "r.periodos" },
    ],
  );
});

on(
  "r.ver",
  async (ctx, v) => {
    const tp = await needTaxpayer(ctx, "m.resumen");
    if (!tp) return;
    const key = v === "anio" ? "anual" : "mensual";
    const cut = v === "mes" || v === "anio" || !v ? todayAR() : resolveCutDate(v);
    const [data, debt, open] = await Promise.all([
      getDashboardData(tp, cut),
      getDebtSummary(tp.id),
      listRequestsForUser(ctx.user, { taxpayerId: tp.id, view: "activas" }, 50),
    ]);
    const period = data.periods.find((p) => p.key === key)!;
    const label = key === "anual" ? `año ${period.from.slice(0, 4)}` : monthName(period.from.slice(0, 7));
    const next = debt.upcoming[0];
    const lines = [
      `Mi resumen de ${tp.name} · ${label}`,
      `Del ${formatDateAR(period.from)} al ${formatDateAR(period.to)}`,
      billingHeadline(period),
      billingDetail(period, data.coverage),
      `Próximo vencimiento: ${
        next
          ? `${next.concept}, ${formatDateAR(next.dueDate)}${next.amountCents === null ? "" : ` — ${formatARS(next.amountCents)}`}`
          : debt.state === "SIN_DATOS"
            ? DUE_NO_DATA
            : "no hay vencimientos pendientes informados."
      }`,
      `Solicitudes abiertas: ${open.length}`,
      "Tu categoría se evalúa con otro período (12 meses): la ves en Categoría y límites.",
    ];
    ctx.say(lines.join("\n"));
    ctx.list("¿Qué querés hacer?", "Ver opciones", [
      { title: "Cambiar período", desc: "Otro mes o el año", a: "r.periodos" },
      { title: "Ver movimientos", desc: "Comprobantes de este período", a: "r.mov", v: `${period.from}|${period.to}` },
      { title: "Ver vencimientos", a: "d.prox" },
      { title: "Categoría y límites", a: "m.cat" },
      { title: T.menu, a: "menu" },
    ]);
  },
  { readOnly: true },
);

on(
  "r.mov",
  async (ctx, v) => {
    const tp = await needTaxpayer(ctx, "m.resumen");
    if (!tp) return;
    const [from, to] = (v ?? "").split("|");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from ?? "") || !/^\d{4}-\d{2}-\d{2}$/.test(to ?? "")) return showMenu(ctx);
    const rows = (await getInvoices(tp.id, from, to)).filter((i) => COUNTED_INVOICE_STATUSES.includes(i.status));
    const shown = rows.slice(0, 8);
    ctx.say(
      rows.length === 0
        ? `Sin comprobantes computables del ${formatDateAR(from)} al ${formatDateAR(to)}.`
        : `Comprobantes del ${formatDateAR(from)} al ${formatDateAR(to)}${rows.length > 8 ? ` (los 8 más recientes de ${rows.length})` : ""}:\n${shown
            .map((i) => `• ${formatDateAR(i.issueDate)} · ${i.recipientName} · ${formatARS(signedInvoiceCents(i))}${isCreditNote(i) ? " (nota de crédito)" : ""}`)
            .join("\n")}\nLista completa en la web: ${ctx.origin}/dashboard/movimientos?c=${tp.id}&desde=${from}&hasta=${to}`,
    );
    ctx.buttons("¿Algo más?", [
      { title: "Cambiar período", a: "r.periodos" },
      { title: T.menu, a: "menu" },
    ]);
  },
  { readOnly: true },
);

// ───────────── Categoría y límites ─────────────

on(
  "m.cat",
  async (ctx, v) => {
    const tp = await needTaxpayer(ctx, "m.cat");
    if (!tp) return;
    // Sin mes: hoy. Con mes (consulta histórica): categoría y tope vigentes al cierre de ese mes.
    const cut = v && /^\d{4}-\d{2}$/.test(v) ? resolveCutDate(v) : todayAR();
    const data = await getDashboardData(tp, cut);
    const rolling = data.periods.find((p) => p.key === "movil12")!;
    const m = data.margin;
    const padron = await getPadronView(tp.studyId, tp.cuit);
    const lines = [
      `Categoría y límites de ${tp.name}${cut === todayAR() ? "" : ` al ${formatDateAR(cut)}`}`,
      ...padronLines(padron).map((l) => `ARCA · ${l}`),
      `Categoría registrada por el estudio: ${data.category.code ?? CATEGORY_NOT_SET}${data.category.since ? ` (desde el ${formatDateAR(data.category.since)})` : ""}`,
      ...evaluationLines(rolling, tp.startDate, todayAR()),
      `Ingresos del período: ${
        rolling.totalCents === null
          ? "no hay información disponible"
          : `${formatARS(rolling.totalCents)}${rolling.coverage === "PARCIAL" ? " (parcial: falta información de una parte del período)" : ""}`
      }`,
      m.available ? `Tope de la categoría ${m.categoryCode} (${m.scaleName}${m.scaleStatus === "DEMO" ? ", ficticia" : ""}): ${formatARS(m.limitCents)}` : "",
      m.available
        ? `${limitHeadline(m)} (${percent(m.percentTenths)} del límite)${m.note ? ` ${m.note}` : ""}`
        : `Hasta el límite de tu categoría: no se puede calcular. ${m.reason}`,
      m.available && m.topCode && m.topLimitCents !== null && m.topCode !== m.categoryCode
        ? `Máximo del monotributo (categoría ${m.topCode}): ${formatARS(m.topLimitCents)}`
        : "",
      "Es una referencia por ingresos: la recategorización oficial es semestral (enero y julio) y la define el estudio.",
    ].filter(Boolean);
    ctx.say(lines.join("\n"));
    ctx.list("¿Qué querés hacer?", "Ver opciones", [
      { title: "Ver detalle", desc: "Escala aplicada y categoría orientativa", a: "k.detalle" },
      { title: "Simular un importe", desc: "Cuánto te quedaría hasta el límite", a: "k.simular" },
      { title: "Ver otra fecha", desc: "Categoría y tope de un mes anterior", a: "k.meses", v: "0" },
      ...(!padronEnabled()
        ? []
        : padron.last?.status === PADRON_STATUS.PENDIENTE
          ? [{ title: "Reintentar en ARCA", desc: "Volver a consultar tu inscripción", a: "k.arca" }]
          : [{ title: "Actualizar desde ARCA", desc: "Consultar tu inscripción de nuevo", a: "k.arca" }]),
      { title: "Consultar mi categoría", desc: "Mandar una consulta al estudio", a: "s.nueva", v: "crear|CATEGORIA" },
      { title: T.menu, a: "menu" },
    ]);
  },
  { readOnly: true },
);

on(
  "k.meses",
  async (ctx, v) => {
    const page = Number(v ?? 0);
    const months = Array.from({ length: 23 }, (_, i) => ymOffset(-(i + 1)));
    const { slice, hasMore } = paginate(months, page);
    ctx.list("¿A qué mes querés ver tu categoría?", "Elegir mes", [
      ...slice.map((ym) => ({ title: monthName(ym), a: "m.cat", v: ym })),
      ...(hasMore ? [{ title: "Meses anteriores", a: "k.meses", v: String(page + 1) }] : []),
      { title: T.back, a: "m.cat" },
    ]);
  },
  { readOnly: true },
);

/** Reintentar o actualizar la verificación en ARCA (misma ficha que la web). */
on("k.arca", async (ctx) => {
  const tp = await needTaxpayer(ctx, "k.arca");
  if (!tp) return;
  const result = await refreshTaxpayerPadron(ctx.user, tp.id, "WHATSAPP");
  if (!result.ok) {
    ctx.say(result.message);
    return showMenu(ctx);
  }
  ctx.say([`Verificación en ARCA de ${tp.name}:`, ...padronLines(result.view)].join("\n"));
  ctx.buttons("¿Algo más?", [
    ...(result.view.last?.status === PADRON_STATUS.PENDIENTE ? [{ title: "Reintentar", a: "k.arca" }] : []),
    { title: "Categoría y límites", a: "m.cat" },
    { title: T.menu, a: "menu" },
  ]);
});

on(
  "k.detalle",
  async (ctx) => {
    const tp = await needTaxpayer(ctx, "k.detalle");
    if (!tp) return;
    const data = await getDashboardData(tp, todayAR());
    const scale = data.category.scale;
    const s = data.category.suggestion;
    if (!scale) {
      ctx.say("No hay una escala vigente cargada por el estudio: sin escala no se puede calcular cuánto te queda hasta el límite.");
    } else {
      const limits = scale.limits.map((l) => `${l.code === data.category.code ? "▶ " : ""}${l.code}: ${formatARS(l.annualLimitCents)}`).join("\n");
      ctx.say(
        `Escala aplicada: ${scale.name}${scale.status === "DEMO" ? " (ficticia)" : ""}\nFuente: ${scale.source}\n${limits}\n\nCategoría orientativa por ingresos: ${
          s.available ? (s.code ?? "por encima de la escala") : `no disponible (${s.reason})`
        }. Solo mira los ingresos; no es una determinación oficial.\nDetalle en la web: ${ctx.origin}/dashboard/categoria?c=${tp.id}`,
      );
    }
    ctx.buttons("¿Algo más?", [
      { title: "Simular un importe", a: "k.simular" },
      { title: "Consultar categoría", a: "s.nueva", v: "crear|CATEGORIA" },
      { title: T.menu, a: "menu" },
    ]);
  },
  { readOnly: true },
);

on(
  "k.simular",
  async (ctx) => {
    const tp = await needTaxpayer(ctx, "k.simular");
    if (!tp) return;
    const data = await getDashboardData(tp, todayAR());
    if (!data.margin.available) {
      ctx.say(`No puedo simular: ${data.margin.reason} Si necesitás saber cómo estás, consultá al estudio.`);
      ctx.buttons("¿Qué hacemos?", [
        { title: "Consultar categoría", a: "s.nueva", v: "crear|CATEGORIA" },
        { title: T.menu, a: "menu" },
      ]);
      return;
    }
    ctx.conv.data.lastPrompt = "k.simular";
    ctx.buttons("¿Qué importe querés simular? Escribilo, por ejemplo 150000 o 150000,50. Esta simulación no crea una factura ni modifica tu categoría.", [
      { title: T.cancel, a: "m.cat" },
    ]);
    ctx.expect("k.monto");
  },
  { readOnly: true },
);

textSteps["k.monto"] = async (ctx, text) => {
  const amount = parseAmountToCents(text);
  if (amount === null || amount <= 0n) {
    ctx.say(T.invalidAmount);
    ctx.expect("k.monto");
    ctx.buttons("Probá de nuevo o volvé.", [{ title: T.cancel, a: "m.cat" }]);
    return;
  }
  const tp = await activeTaxpayer(ctx);
  if (!tp) return showMenu(ctx);
  const data = await getDashboardData(tp, todayAR());
  const rolling = data.periods.find((p) => p.key === "movil12")!;
  const now = data.margin;
  const sim = computeMargin(data.category.code, tp.startDate, { ...rolling, totalCents: (rolling.totalCents ?? 0n) + amount }, data.category.scale);
  ctx.conv.step = null;
  if (!now.available || !sim.available || rolling.totalCents === null) {
    ctx.say("No pude simular con los datos disponibles. Consultá al estudio.");
  } else {
    ctx.say(
      `Si sumás ${formatARS(amount)} a ${limitPeriod(now)}, contra el límite de tu categoría ${now.categoryCode} (${formatARS(
        now.limitCents,
      )}):\n• Hoy: ${limitShort(now)}\n• Con ese importe: ${limitShort(sim)}\n\nEsta simulación no crea una factura ni modifica tu categoría, y no es una recomendación. Ante cualquier decisión, consultá al estudio.`,
    );
  }
  ctx.buttons("¿Qué querés hacer?", [
    { title: "Simular otro importe", a: "k.simular" },
    { title: "Consultar al estudio", a: "s.nueva", v: "crear|CATEGORIA" },
    { title: T.menu, a: "menu" },
  ]);
};

// ───────────── Deudas y vencimientos ─────────────

on("m.deudas", async (ctx) => {
  const tp = await needTaxpayer(ctx, "m.deudas");
  if (!tp) return;
  ctx.list(`Deudas y vencimientos de ${tp.name}. ¿Qué querés ver?`, "Ver opciones", [
    { title: "Próximos vencimientos", a: "d.prox" },
    { title: "Deudas registradas", a: "d.reg" },
    { title: "Informar un pago", desc: "Con el comprobante", a: "d.pago" },
    { title: "Consultar una diferencia", a: "d.dif" },
    { title: T.menu, a: "menu" },
  ]);
});

on(
  "d.prox",
  async (ctx) => {
    const tp = await needTaxpayer(ctx, "d.prox");
    if (!tp) return;
    const d = await getDebtSummary(tp.id);
    ctx.say(
      d.state === "SIN_DATOS"
        ? `Todavía no hay vencimientos informados para ${tp.name}. Que no figure ninguno no significa que no haya: consultá tu próximo vencimiento con el estudio.`
        : d.upcoming.length === 0
          ? `${tp.name}: sin registros de próximos vencimientos.`
          : `Próximos vencimientos de ${tp.name}:\n${d.upcoming
              .slice(0, 8)
              .map((o) => `• ${o.concept} (${monthName(o.period)}): ${formatDateAR(o.dueDate)} — ${o.amountCents === null ? "importe no informado" : formatARS(o.amountCents)} · ${o.source}`)
              .join("\n")}`,
    );
    ctx.buttons("¿Algo más?", [
      { title: "Informar un pago", a: "d.pago" },
      { title: "Deudas registradas", a: "d.reg" },
      { title: T.menu, a: "menu" },
    ]);
  },
  { readOnly: true },
);

on(
  "d.reg",
  async (ctx) => {
    const tp = await needTaxpayer(ctx, "d.reg");
    if (!tp) return;
    const d = await getDebtSummary(tp.id);
    const lines = [`Deudas de ${tp.name}`, debtStateText(d)];
    for (const o of d.overdue.slice(0, 8)) {
      lines.push(`• ${o.concept} (${monthName(o.period)}): venció ${formatDateAR(o.dueDate)} — ${o.amountCents === null ? "importe no informado" : formatARS(o.amountCents)} · pendiente`);
    }
    if (d.overdue.length) lines.push(`Total vencido con importe informado: ${formatARS(d.overdueTotalCents)}. No incluye intereses.`);
    for (const o of d.paymentInformed.slice(0, 5)) lines.push(`• ${o.concept} (${monthName(o.period)}): pago informado, pendiente de verificación del estudio`);
    if (d.review) lines.push(`Información al ${formatDateAR(d.review.asOfDate)} · ${d.review.source}`);
    ctx.say(lines.join("\n"));
    ctx.buttons("¿Algo más?", [
      { title: "Informar un pago", a: "d.pago" },
      { title: "Consultar diferencia", a: "d.dif" },
      { title: T.menu, a: "menu" },
    ]);
  },
  { readOnly: true },
);

// ───────────── Documentos ─────────────

on("m.docs", async (ctx) => {
  const tp = await needTaxpayer(ctx, "m.docs");
  if (!tp) return;
  ctx.list(`Documentos de ${tp.name}. ¿Qué necesitás?`, "Ver opciones", [
    ...docRequestRows(),
    { title: "Ver mis documentos", desc: "Los que compartió el estudio", a: "doc.ver" },
    { title: "Enviar documentación", desc: "Foto o PDF", a: "doc.enviar" },
    { title: T.menu, a: "menu" },
  ]);
});

on(
  "doc.ver",
  async (ctx) => {
    const tp = await needTaxpayer(ctx, "doc.ver");
    if (!tp) return;
    const docs = await listDocuments(ctx.user, { taxpayerId: tp.id });
    if (docs.length === 0) {
      ctx.say(`${tp.name} no tiene documentos compartidos todavía.`);
      ctx.buttons("¿Algo más?", [
        { title: "Pedir un documento", a: "m.docs" },
        { title: T.menu, a: "menu" },
      ]);
      return;
    }
    const categories = [...new Set(docs.map((d) => d.category))];
    if (categories.length === 1) return listDocs(ctx, `${categories[0]}|0`);
    ctx.list("¿Qué tipo de documento?", "Elegir tipo", [
      { title: "Todos", desc: `${docs.length} documentos`, a: "doc.lista", v: "TODOS|0" },
      ...categories.slice(0, 7).map((c) => ({ title: DOC_CATEGORY_LABEL[c] ?? c, desc: `${docs.filter((d) => d.category === c).length} documentos`, a: "doc.lista", v: `${c}|0` })),
      { title: T.back, a: "m.docs" },
    ]);
  },
  { readOnly: true },
);

async function listDocs(ctx: Ctx, v?: string) {
  const tp = await needTaxpayer(ctx, "doc.ver");
  if (!tp) return;
  const [category, pageRaw] = (v ?? "TODOS|0").split("|");
  const all = (await listDocuments(ctx.user, { taxpayerId: tp.id, category: category === "TODOS" ? undefined : category })).filter(
    (d) => category === "TODOS" || d.category === category,
  );
  const { slice, hasMore, page } = paginate(all, Number(pageRaw ?? 0));
  if (slice.length === 0) {
    ctx.say(T.sinRegistros);
    return showMenu(ctx);
  }
  ctx.list("Elegí un documento:", "Ver documentos", [
    ...slice.map((d) => ({ title: d.fileName, desc: `${formatDateAR(d.createdAt.toISOString().slice(0, 10))} · ${formatBytes(d.sizeBytes)}`, a: "doc.uno", v: d.id })),
    ...(hasMore ? [{ title: T.more, a: "doc.lista", v: `${category}|${page + 1}` }] : []),
    { title: T.back, a: "m.docs" },
  ]);
}
on("doc.lista", listDocs, { readOnly: true });

on(
  "doc.uno",
  async (ctx, v) => {
    // Se valida en el servidor: el documento tiene que ser visible para este usuario ahora.
    const doc = v ? await getAuthorizedDocument(ctx.user, v) : null;
    if (!doc || doc.taxpayerId !== ctx.taxpayerId) {
      ctx.say("Ese documento no está disponible.");
      return showMenu(ctx);
    }
    ctx.say(
      `${doc.fileName} (${DOC_CATEGORY_LABEL[doc.category] ?? doc.category}, ${formatBytes(doc.sizeBytes)}).\nPara descargarlo, abrilo en la web con tu sesión iniciada: ${ctx.origin}/documentos/${doc.id}/descargar\nEl enlace solo funciona para vos: pide iniciar sesión y revisa tus permisos.`,
    );
    ctx.buttons("¿Algo más?", [
      { title: "Ver otro documento", a: "doc.ver" },
      { title: T.menu, a: "menu" },
    ]);
  },
  { readOnly: true },
);

export { ymOffset, needTaxpayer };
