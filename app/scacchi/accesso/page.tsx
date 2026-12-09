export const metadata = { title: 'Accesso · Scacchi' };

export default async function AccessoPage({ searchParams }: { searchParams: Promise<{ errore?: string }> }) {
  const { errore } = await searchParams;
  return (
    <div className="flex min-h-screen items-center justify-center bg-[#312e2b] p-6 text-[#e8e6e3]">
      <div className="max-w-md rounded-lg bg-[#262421] p-6 text-center">
        <p className="text-4xl">♞</p>
        <h1 className="mt-2 text-xl font-bold text-white">Area scacchi</h1>
        <p className="mt-2 text-sm text-[#c3c2c1]">
          {errore === 'link'
            ? 'Questo link di accesso non vale più: è già stato usato o è scaduto. Chiedi un link nuovo.'
            : 'Per entrare serve il tuo link personale di accesso.'}
        </p>
      </div>
    </div>
  );
}
