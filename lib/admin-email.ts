// Email dell'unico amministratore del gestionale (login Google di Mauro).
// Configurabile con ADMIN_EMAIL (per esempio nei test); senza, vale quella di Mauro.
// Modulo senza dipendenze: lo usano sia next-auth (lib/auth.ts) sia i controlli delle rotte.

export const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'altamura.mauro@gmail.com').trim().toLowerCase();

/** L'email è quella dell'admin? (confronto senza maiuscole e spazi) */
export const eAdminEmail = (email: unknown) =>
  typeof email === 'string' && email.trim().toLowerCase() === ADMIN_EMAIL;
