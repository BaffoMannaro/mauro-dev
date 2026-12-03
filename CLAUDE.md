@AGENTS.md

## Test del collaudo
- `test/collaudo/` (requisiti in `docs/collaudo/requisiti.md`) e `test/sicurezza-collaudo/` vengono dal collaudo del 03/12/2026: descrivono decisioni di Mauro. Non si modificano per far passare il codice; se uno sembra sbagliato, si chiede a Mauro.
- Prima di ogni commit che tocca la logica (`lib/`, rotte in `app/**/route.ts`, `proxy.ts`) si lancia `npm run mutanti`: misura con i mutanti solo i file cambiati rispetto a `origin/master`. Sotto il 70% non si committa: si aggiungono test, senza toccare quelli del collaudo.
