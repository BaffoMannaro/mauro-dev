#!/usr/bin/env bash
# Mutanti solo sui file di logica cambiati (strato 6 del collaudo).
# Dice se i test scoprono gli errori introdotti apposta nel codice appena scritto.
#
# Uso:   bash scripts/mutanti-diff.sh [base]      (base predefinita: origin/master)
# Conta: i file .ts in lib/ e le rotte (app/**/route.ts) e proxy.ts cambiati rispetto alla base, quelli modificati e non ancora
#        committati e quelli nuovi; mai i test.
# Esce:  0 se il punteggio è almeno SOGLIA (predefinita 70) o se non c'è niente da misurare,
#        1 se è sotto, 2 se la misura non riesce.
# Stryker non è nelle dipendenze del progetto: sta in STRYKER_DIR
# (predefinita ~/officina-claude/strumenti-stryker).
# Qui i test con il database usano PGlite in memoria (un database per processo): Stryker li
# lancia tutti. I mutanti statici (costanti a livello di modulo) si ignorano: rilancerebbero
# la suite intera per ognuno.
set -euo pipefail

BASE="${1:-origin/master}"
SOGLIA="${SOGLIA:-70}"
STRYKER_DIR="${STRYKER_DIR:-$HOME/officina-claude/strumenti-stryker}"
CORE="$STRYKER_DIR/node_modules/@stryker-mutator/core/bin/stryker.js"
RUNNER="$STRYKER_DIR/node_modules/@stryker-mutator/vitest-runner/dist/src/index.js"

cd "$(git rev-parse --show-toplevel)"
[ -f "$CORE" ] || { echo "Stryker non trovato in $STRYKER_DIR: imposta STRYKER_DIR." >&2; exit 2; }
git rev-parse --verify -q "$BASE^{commit}" >/dev/null || { echo "Base $BASE sconosciuta." >&2; exit 2; }

FILE="$( {
  git diff --name-only --diff-filter=AM "$BASE"...HEAD -- 'lib/*.ts' 'app/*route.ts' proxy.ts
  git diff --name-only --diff-filter=AM -- 'lib/*.ts' 'app/*route.ts' proxy.ts
  git ls-files --others --exclude-standard -- 'lib/*.ts' 'app/*route.ts' proxy.ts
} | grep -vE '(__tests__/|\.test\.ts$|\.d\.ts$)' | sort -u || true )"

if [ -z "$FILE" ]; then
  echo "Nessun file di logica cambiato rispetto a $BASE: niente da misurare."
  exit 0
fi
echo "File da mutare:"; printf '  %s\n' $FILE

CONF="stryker.diff.json"; VCONF="vitest.diff.config.ts"; RAPPORTO="reports/mutation/diff.json"
trap 'rm -f "$CONF" "$VCONF"' EXIT
cat > "$VCONF" <<'EOF'
import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./', import.meta.url)) } },
  test: {
    globals: true, environment: 'node',
    include: ['**/*.test.ts'],
    exclude: ['**/node_modules/**', '.next/**', '.stryker-tmp/**'],
    hookTimeout: 60000, testTimeout: 60000,
  },
});
EOF
python3 -I - "$CONF" "$RUNNER" "$VCONF" "$RAPPORTO" $FILE <<'PY'
import json, sys
conf, runner, vconf, rapporto, *file = sys.argv[1:]
json.dump({"plugins": [runner], "testRunner": "vitest", "vitest": {"configFile": vconf},
           "mutate": file, "reporters": ["json"], "jsonReporter": {"fileName": rapporto},
           "concurrency": 6, "timeoutMS": 30000, "ignoreStatic": True}, open(conf, "w"), indent=2)
PY

mkdir -p reports
echo "Prova dei mutanti in corso (qualche minuto)..."
node "$CORE" run "$CONF" > reports/mutanti-diff.log 2>&1 || {
  # Il runner di Vitest lancia solo i test che importano i file mutati: se non ce n'è nessuno,
  # Stryker si ferma. Non è un errore della misura: quei file non hanno test.
  if grep -q "No tests were executed" reports/mutanti-diff.log; then
    echo "Totale: nessun test usa questi file (0%). Soglia: ${SOGLIA}%."
    echo "SOTTO SOGLIA: scrivi i test dei file qui sopra."
    exit 1
  fi
  echo "Stryker si è fermato con un errore: vedi reports/mutanti-diff.log" >&2; exit 2; }

python3 -I - "$RAPPORTO" "$SOGLIA" <<'PY'
import json, sys
r = json.load(open(sys.argv[1])); soglia = float(sys.argv[2])
uccisi = tot = 0; senza = []
for nome, f in sorted(r.get("files", {}).items()):
    ms = f.get("mutants", [])
    # Un file che nessun test senza database raggiunge (strumenti MCP, caricamento della
    # dashboard) non si misura qui: Stryker lancia i test in parallelo e quelli con il
    # database restano fuori. Si elenca a parte e non entra nella soglia.
    if ms and all(m.get("status") == "NoCoverage" for m in ms):
        senza.append("%s (%d mutanti)" % (nome, len(ms))); continue
    u = s = 0; vivi = []
    for m in ms:
        st = m.get("status")
        if st in ("Killed", "Timeout"): u += 1
        elif st in ("Survived", "NoCoverage"):
            s += 1
            vivi.append("    riga %s: %s%s" % (m["location"]["start"]["line"], m.get("mutatorName"),
                        " (nessun test passa di qui)" if st == "NoCoverage" else ""))
    uccisi += u; tot += u + s
    print("%s: %d scoperti su %d" % (nome, u, u + s))
    print("\n".join(vivi[:15]) + ("\n    ... e altri %d" % (len(vivi) - 15) if len(vivi) > 15 else ""))
if senza:
    print("\nNon misurati: li raggiungono solo i test con il database, che vanno lanciati a mano con un DATABASE_URL di prova.")
    print("\n".join("  " + x for x in senza))
if not tot:
    print("\nNessun file misurabile con i mutanti: servono test senza database.")
    sys.exit(1)
p = 100.0 * uccisi / tot
print("\nTotale: %d scoperti su %d (%.0f%%). Soglia: %.0f%%." % (uccisi, tot, p, soglia))
if p < soglia:
    print("SOTTO SOGLIA: aggiungi test che facciano fallire i mutanti sopravvissuti qui sopra.")
    sys.exit(1)
print("OK.")
PY
