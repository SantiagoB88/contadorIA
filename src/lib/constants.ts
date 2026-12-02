export const ROLES = { ADMIN: "ADMIN", CLIENTE: "CLIENTE" } as const;
export type Role = (typeof ROLES)[keyof typeof ROLES];

export const ACCESS_STATUS = { APROBADO: "APROBADO", REVOCADO: "REVOCADO" } as const;

export const REQUEST_STATUS = { PENDIENTE: "PENDIENTE", APROBADO: "APROBADO", RECHAZADO: "RECHAZADO" } as const;

export const TOKEN_TYPE = { VERIFICAR_CORREO: "VERIFICAR_CORREO", RESTABLECER_CLAVE: "RESTABLECER_CLAVE", ACTIVAR_CUENTA: "ACTIVAR_CUENTA" } as const;

export const INVOICE_STATUS = {
  VERIFICADO: "VERIFICADO",
  BORRADOR: "BORRADOR",
  EN_PROCESO: "EN_PROCESO",
  SIMULADO: "SIMULADO",
  RECHAZADO: "RECHAZADO",
  // ARCA (WSFEv1): autorizada con CAE, o pedida sin respuesta (hay que consultar a ARCA antes de reintentar).
  AUTORIZADO: "AUTORIZADO",
  PENDIENTE_VERIFICACION: "PENDIENTE_VERIFICACION",
} as const;


export const INVOICE_SOURCE = {
  DATOS_FICTICIOS: "DATOS_FICTICIOS",
  CARGA_MANUAL: "CARGA_MANUAL",
  FACTURADOR: "FACTURADOR",
} as const;

export const SOURCE_LABEL: Record<string, string> = {
  DATOS_FICTICIOS: "Datos ficticios de demo",
  CARGA_MANUAL: "Cargado por el estudio",
  FACTURADOR: "Facturador (simulación)",
};

export const STATUS_LABEL: Record<string, string> = {
  VERIFICADO: "Verificado",
  BORRADOR: "Borrador",
  EN_PROCESO: "En proceso",
  SIMULADO: "Emitida (simulación)",
  RECHAZADO: "Rechazada",
  AUTORIZADO: "Autorizada por ARCA (con CAE)",
  PENDIENTE_VERIFICACION: "Pendiente de verificación con ARCA",
};

export const DOC_TYPE_LABEL: Record<string, string> = {
  CUIT: "CUIT",
  DNI: "DNI",
  SIN_IDENTIFICAR: "Sin identificar",
};

export const TAX_CONDITION_LABEL: Record<string, string> = {
  CONSUMIDOR_FINAL: "Consumidor final",
  RESPONSABLE_INSCRIPTO: "Responsable inscripto",
  MONOTRIBUTO: "Monotributista",
  EXENTO: "Exento",
};

export const DEMO_POINT_OF_SALE = 1;
export const MONOTRIBUTO_INVOICE_TYPE = "C";

// Modo de trabajo:
// - DEMO: datos de ejemplo, banner de demo, facturas simuladas que suman en los indicadores.
// - PILOTO: servidor con personas reales (contadoria.co). Sin banner ni datos de ejemplo; la facturación sigue
//   simulada (no hay conexión con ARCA) y se aclara en cada pantalla, pero esas facturas NO suman como ingresos.
export const APP_MODE = process.env.APP_MODE ?? "DEMO";
export const IS_DEMO = APP_MODE === "DEMO";

// Solo estos estados suman en los indicadores. Borradores, en proceso y rechazos quedan fuera. Las facturas simuladas
// suman solo en la demo: con personas reales no son ingresos. Las consultas siempre filtran por ambiente.
export const COUNTED_INVOICE_STATUSES: string[] = IS_DEMO ? [INVOICE_STATUS.VERIFICADO, INVOICE_STATUS.SIMULADO] : [INVOICE_STATUS.VERIFICADO];

// Una factura autorizada por ARCA suma solo si se autorizó en PRODUCCIÓN (lo dice su propio registro, no la
// configuración actual): las de homologación son pruebas y nunca suman, aunque la app pase después a producción.
const PRODUCTION_AUTHORIZED = { status: INVOICE_STATUS.AUTORIZADO, arcaEnv: "PRODUCCION" };

/** Filtro de Prisma para las facturas que suman como ingreso. */
export const COUNTED_INVOICE_WHERE = { OR: [{ status: { in: COUNTED_INVOICE_STATUSES } }, PRODUCTION_AUTHORIZED] };

/** ¿Esta factura suma como ingreso? (mismo criterio que COUNTED_INVOICE_WHERE) */
export function isCountedInvoice(inv: { status: string; arcaEnv?: string | null }): boolean {
  return COUNTED_INVOICE_STATUSES.includes(inv.status) || (inv.status === PRODUCTION_AUTHORIZED.status && inv.arcaEnv === PRODUCTION_AUTHORIZED.arcaEnv);
}

/** Aviso único de la facturación mientras no haya conexión con ARCA (web y bot dicen lo mismo). */
export const BILLING_SIMULATED_NOTICE =
  "La facturación todavía no está conectada con ARCA: los comprobantes se emiten en forma simulada, sin CAE y sin validez fiscal.";

export const SESSION_COOKIE = "cs_session";
export const SESSION_DAYS = 7;

// Categorías del monotributo que admite la escala (los límites salen de cada versión de escala).
export const CATEGORY_CODES = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K"] as const;

export const SCALE_STATUS = { DEMO: "DEMO", VALIDADA: "VALIDADA" } as const;

export const OBLIGATION_STATUS = {
  PENDIENTE: "PENDIENTE",
  PAGO_INFORMADO: "PAGO_INFORMADO",
  PAGO_VERIFICADO: "PAGO_VERIFICADO",
  ANULADA: "ANULADA",
} as const;

export const OBLIGATION_STATUS_LABEL: Record<string, string> = {
  PENDIENTE: "Pendiente",
  PAGO_INFORMADO: "Pago informado (sin verificar)",
  PAGO_VERIFICADO: "Pago verificado por el estudio",
  ANULADA: "Anulada",
};

export const DEBT_REVIEW_STATUS = { REVISADA: "REVISADA", PENDIENTE_REVISION: "PENDIENTE_REVISION" } as const;

export const STUDY_SOURCE = "Cargado por el estudio";

// Solicitudes al estudio (entrega 5).
export const SR_STATUS = {
  ABIERTA: "ABIERTA",
  EN_CURSO: "EN_CURSO",
  ESPERANDO_CLIENTE: "ESPERANDO_CLIENTE",
  RESUELTA: "RESUELTA",
} as const;

export const SR_STATUS_LABEL: Record<string, string> = {
  ABIERTA: "Nueva",
  EN_CURSO: "En curso",
  ESPERANDO_CLIENTE: "Esperando respuesta del cliente",
  RESUELTA: "Resuelta",
};

export const SR_TOPIC_LABEL: Record<string, string> = {
  ALTA: "Alta o acceso",
  AYUDA: "Ayuda con la configuración (pedido de llamada)",
  FACTURACION: "Facturación",
  CATEGORIA: "Categoría y límites",
  DEUDAS: "Deudas y vencimientos",
  DOCUMENTACION: "Documentación",
  PAGO: "Pago informado",
  OTRO: "Otra consulta",
};

export const SR_PRIORITY_LABEL: Record<string, string> = { NORMAL: "Normal", ALTA: "Alta" };

export const MESSAGE_VISIBILITY = { PUBLICA: "PUBLICA", INTERNA: "INTERNA" } as const;

// Canal de origen. Por ahora solo existe la web; el campo queda para un canal futuro.
export const CHANNEL = { WEB: "WEB", WHATSAPP: "WHATSAPP" } as const;
export const CHANNEL_LABEL: Record<string, string> = { WEB: "web", WHATSAPP: "WhatsApp" };

export const DOC_VISIBILITY = { CLIENTE: "CLIENTE", INTERNO: "INTERNO" } as const;

export const DOC_CATEGORY_LABEL: Record<string, string> = {
  CONSTANCIA: "Constancia",
  COMPROBANTE_PAGO: "Comprobante de pago",
  DECLARACION: "Declaración o formulario",
  FACTURA: "Factura o comprobante",
  ADJUNTO: "Adjunto de una solicitud",
  OTRO: "Otro",
};

// Archivos: solo PDF, PNG y JPEG, hasta 3 por envío. En la compu, 10 MB cada uno y 30 MB en total;
// en Vercel, 4 MB en total (límite de la plataforma). Los valores salen de next.config.ts.
export const MAX_FILE_MB = Number(process.env.NEXT_PUBLIC_MAX_FILE_MB ?? 10);
export const MAX_UPLOAD_MB = Number(process.env.NEXT_PUBLIC_MAX_UPLOAD_MB ?? 30);
export const MAX_FILE_BYTES = MAX_FILE_MB * 1024 * 1024;
export const MAX_FILES_PER_UPLOAD = 3;

// Texto visible de cada evento de la auditoría (el código queda en la base).
export const AUDIT_ACTION_LABEL: Record<string, string> = {
  LOGIN: "Ingresó",
  FISCAL_KEY_SAVED: "Guardó la clave fiscal (cifrada)",
  FISCAL_KEY_REPLACED: "Reemplazó la clave fiscal guardada",
  FISCAL_KEY_DELETED: "Borró la clave fiscal guardada",
  FISCAL_KEY_VIEWED: "Vio la clave fiscal guardada",
  SEED: "Creó los datos de demo",
  USER_REGISTER: "Se registró",
  EMAIL_VERIFIED: "Verificó su correo",
  PASSWORD_RESET_REQUEST: "Pidió recuperar la contraseña",
  PASSWORD_RESET: "Restableció su contraseña",
  PASSWORD_CHANGE: "Cambió su contraseña",
  PASSWORD_RESET_BY_ADMIN: "Blanqueó la contraseña de un usuario",
  EMAIL_CONFIRMED_BY_ADMIN: "Confirmó el correo de un usuario",
  TAXPAYER_START_DATE: "Cargó la fecha de inicio de actividad",
  PROFILE_UPDATE: "Actualizó su perfil",
  ACCESS_REQUEST_CREATE: "Pidió asociarse a un CUIT",
  ACCESS_REQUEST_APPROVE: "Aprobó una asociación",
  ACCESS_REQUEST_REJECT: "Rechazó una asociación",
  ACCESS_REVOKE: "Revocó un acceso",
  USER_SUSPEND: "Suspendió a un usuario",
  USER_REACTIVATE: "Reactivó a un usuario",
  INVOICE_MANUAL_CREATE: "Cargó un comprobante manual",
  INVOICE_DRAFT_CREATE: "Creó un borrador de factura",
  INVOICE_DRAFT_UPDATE: "Editó un borrador de factura",
  INVOICE_DRAFT_DELETE: "Eliminó un borrador de factura",
  INVOICE_DRAFT_DUPLICATE: "Creó un borrador a partir de otra factura",
  INVOICE_SIMULATED: "Emitió una factura (simulación)",
  INVOICE_REJECTED: "Simuló un rechazo de factura",
  CATEGORY_UPDATE: "Registró una categoría",
  COVERAGE_UPDATE: "Actualizó la cobertura de datos",
  SCALE_CREATE: "Creó una versión de escala",
  SCALE_UPDATE: "Editó una escala",
  OBLIGATION_CREATE: "Cargó un vencimiento",
  OBLIGATION_STATUS: "Cambió el estado de un vencimiento",
  OBLIGATION_PAYMENT_INFORMED: "Informó un pago",
  DEBT_REVIEW: "Registró una revisión de deuda",
  REQUEST_CREATE: "Creó una solicitud",
  REQUEST_MESSAGE: "Escribió en una solicitud",
  REQUEST_INTERNAL_NOTE: "Agregó una nota interna",
  REQUEST_UPDATE: "Actualizó una solicitud",
  DOCUMENT_UPLOAD: "Subió un documento",
  DOCUMENT_VISIBILITY: "Cambió quién ve un documento",
  CHANNEL_LINK_CODE: "Generó un código para vincular WhatsApp",
  CHANNEL_LINK: "Vinculó su WhatsApp",
  CHANNEL_UNLINK: "Desvinculó un WhatsApp",
  CHANNEL_LINK_FAILED: "Intento fallido de vincular WhatsApp",
  REQUEST_CLOSED_BY_CLIENT: "El cliente marcó una solicitud como resuelta",
};
