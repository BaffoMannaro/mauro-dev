import { NextRequest } from 'next/server';
import { clienteDellaSessione, CLIENT_COOKIE } from '@/lib/client-auth';

// Ritorna l'id del cliente autenticato dalla sessione portale, o null
// (sessione scaduta, revocata all'uscita, portale disattivato o scheda che non esiste più).
export async function clienteDallaRichiesta(req: NextRequest): Promise<number | null> {
  return clienteDellaSessione(req.cookies.get(CLIENT_COOKIE)?.value);
}
