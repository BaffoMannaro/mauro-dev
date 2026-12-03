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
# Gruppi: i file si dividono in gruppi di circa RIGHE_GRUPPO righe (predefinite 800), uno Stryker
#        per gruppo, ognuno con il suo rapporto. Un diff grande dà così risultati parziali e, se
#        si ferma, RIPRENDI=1 salta i gruppi già misurati.
# Avanzamento: tail -f reports/mutanti-diff.log (una riga ogni 10 secondi).
# Qui i test con il database usano PGlite in memoria (un database per processo): Stryker li
# lancia tutti. I mutanti statici (costanti a livello di modulo) si ignorano: rilancerebbero
# la suite intera per ognuno.
set -euo pipefail
# Tutto tra { e "exit }": bash lo legge intero prima di eseguirlo, così modificare lo script
# mentre gira non cambia il giro in corso.
{

BASE="${1:-origin/master}"
SOGLIA="${SOGLIA:-70}"
RIGHE_GRUPPO="${RIGHE_GRUPPO:-800}"
RIPRENDI="${RIPRENDI:-0}"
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

CONF="stryker.diff.json"; VCONF="vitest.diff.config.ts"; CARTELLA="reports/mutation"
LOG="reports/mutanti-diff.log"; SENZA="$CARTELLA/senza-test.txt"
trap 'rm -f "$CONF" "$VCONF"' EXIT
cat > "$VCONF" <<'EOF'
// Estende vitest.config.ts del progetto (alias, variabili d'ambiente dei test, tempi).
import { defineConfig, mergeConfig } from 'vitest/config';
import base from './vitest.config';
export default mergeConfig(base, defineConfig({
  test: { exclude: ['.stryker-tmp/**'], hookTimeout: 60000, testTimeout: 60000 },
}));
EOF

mkdir -p "$CARTELLA"
if [ "$RIPRENDI" != 1 ]; then rm -f "$CARTELLA"/diff-*.json "$SENZA" "$LOG"; fi
touch "$SENZA"

# Gruppi di circa RIGHE_GRUPPO righe, nell'ordine dei file; un file più grande fa gruppo da solo.
GRUPPI="$(python3 -I - "$RIGHE_GRUPPO" $FILE <<'PY2'
import sys
limite, *file = int(sys.argv[1]), *sys.argv[2:]
gruppi, cur, righe = [], [], 0
for f in file:
    n = sum(1 for _ in open(f, encoding="utf-8", errors="replace"))
    if cur and righe + n > limite:
        gruppi.append(cur); cur, righe = [], 0
    cur.append(f); righe += n
if cur: gruppi.append(cur)
print("\n".join(" ".join(g) for g in gruppi))
PY2
)"
TOT_GRUPPI="$(printf '%s\n' "$GRUPPI" | wc -l | tr -d ' ')"

N=0
while IFS= read -r GRUPPO; do
  N=$((N + 1)); RAPPORTO="$CARTELLA/diff-$N.json"
  if [ "$RIPRENDI" = 1 ] && [ -f "$RAPPORTO" ]; then echo "Gruppo $N di $TOT_GRUPPI: già misurato."; continue; fi
  echo "Gruppo $N di $TOT_GRUPPI ($(echo $GRUPPO | wc -w | tr -d ' ') file): prova dei mutanti in corso..."
  python3 -I - "$CONF" "$RUNNER" "$VCONF" "$RAPPORTO" $GRUPPO <<'PY2'
import json, re, sys
conf, runner, vconf, rapporto, *file = sys.argv[1:]
# Stryker legge "mutate" come modelli di ricerca: [id], [token] e (gruppo) delle rotte di Next
# vanno chiusi in una classe ([[]id[]]). La barra rovesciata non serve: Stryker la cambia in /.
file = [re.sub(r"[][*?{}()]", lambda m: "[" + m.group(0) + "]", f) for f in file]
json.dump({"plugins": [runner], "testRunner": "vitest", # related: false = la prova iniziale lancia tutti i test, non solo quelli che importano i
           # file mutati in modo statico: i test che caricano le rotte con import() dopo una
           # scansione del disco (rotte-admin di Mauro Dev App) altrimenti restano fuori.
           "vitest": {"configFile": vconf, "related": False},
           "mutate": file, "reporters": ["json", "progress-append-only"],
           "jsonReporter": {"fileName": rapporto},
           "concurrency": 6, "timeoutMS": 30000, "ignoreStatic": True,
           # la prova iniziale con tutta la suite supera i 5 minuti di default (gruppo 6 di Mauro Dev App)
           "dryRunTimeoutMinutes": 20}, open(conf, "w"), indent=2)
PY2
  echo "=== Gruppo $N di $TOT_GRUPPI: $GRUPPO" >> "$LOG"
  INIZIO_LOG="$(wc -l < "$LOG" | tr -d ' ')"  # wc su macOS mette spazi davanti al numero
  node "$CORE" run "$CONF" < /dev/null >> "$LOG" 2>&1 || {
    # Il runner di Vitest lancia solo i test che importano i file mutati: se non ce n'è nessuno,
    # Stryker si ferma. Non è un errore della misura: quei file non hanno test.
    if tail -n +"$INIZIO_LOG" "$LOG" | grep -q "No tests were executed"; then
      printf '%s\n' $GRUPPO >> "$SENZA"; echo '{"files": {}}' > "$RAPPORTO"; continue
    fi
    echo "Stryker si è fermato con un errore nel gruppo $N: vedi $LOG (RIPRENDI=1 per ripartire da qui)" >&2; exit 2; }
done <<< "$GRUPPI"

python3 -I - "$SOGLIA" "$SENZA" "$CARTELLA"/diff-*.json <<'PY'
import json, sys
soglia, senza_test, *rapporti = sys.argv[1:]; soglia = float(soglia)
file_tutti = {}
for r in rapporti: file_tutti.update(json.load(open(r)).get("files", {}))
nessun_test = [x for x in open(senza_test).read().split() if x]
uccisi = tot = 0; senza = []
for nome, f in sorted(file_tutti.items()):
    ms = f.get("mutants", [])
    # Un file che nessun test raggiunge si elenca a parte e non entra nel punteggio,
    # ma la misura non passa finché i suoi test non ci sono.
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
if nessun_test:
    print("\nNessun test usa questi file (contano come 0%):")
    print("\n".join("  " + x for x in nessun_test))
if senza:
    print("\nNon misurati: nessun test passa di qui (qui anche i test con il database girano, con PGlite).")
    print("\n".join("  " + x for x in senza))
if not tot:
    print("\nNessun file misurabile con i mutanti: servono test.")
    sys.exit(1)
p = 100.0 * uccisi / tot
print("\nTotale: %d scoperti su %d (%.0f%%). Soglia: %.0f%%." % (uccisi, tot, p, soglia))
if p < soglia:
    print("SOTTO SOGLIA: aggiungi test che facciano fallire i mutanti sopravvissuti qui sopra.")
    sys.exit(1)
if nessun_test or senza:
    print("SOTTO SOGLIA: il punteggio passa, ma i file senza test qui sopra vanno coperti.")
    sys.exit(1)
print("OK.")
PY
exit
}
