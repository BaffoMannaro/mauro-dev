# Requisiti · Mauro Dev App · strato 4 (codice esistente)

Fonte: le risposte di Mauro del 02/12/2026 (`decisioni.md`). Non vengono dal codice. Dove un requisito cambia quello che l'app fa oggi c'è scritto «decisione di Mauro». Come si chiamano rotte e funzioni, che forma hanno le tabelle e come si scrive un test con il database finto sta nel contratto.

Parole usate:
- **scheda**: una riga di `clienti`. Ogni preventivo, fattura, canone, intervento, lavoro e richiesta appartiene a una scheda tramite il suo `cliente_id`.
- **link pubblico**: l'indirizzo `/p/<token>` di un preventivo, che Mauro manda al cliente.
- **portale**: l'area riservata del cliente. Si entra con un link d'accesso mandato per email; poi si ha una sessione.
- **chiuso**: un preventivo accettato o rifiutato.
- **scaduto**: un preventivo inviato la cui data di scadenza è passata.

## A. Ciclo di vita del preventivo

**R1 · Chi può accettare.** Un preventivo inviato e non scaduto si accetta in due modi:
- dal link pubblico, da chiunque abbia il link, lasciando nome ed email;
- dal portale, dal cliente con una sessione valida, ma solo se il preventivo è della sua scheda.

Dopo l'accettazione lo stato è `accettato` e c'è la data dell'accettazione.

Esempi:
- preventivo della scheda A, accettato dal portale dal cliente A: riesce;
- lo stesso preventivo, dal portale, dal cliente B: rifiutato, e lo stato non cambia.

**R2 · Scaduto.** Su un preventivo scaduto il cliente **non può fare nulla**: né dal link pubblico né dal portale si accetta o si rifiuta. La risposta è un errore, lo stato resta `inviato` e non parte nessuna email. La pagina pubblica si apre e dice che è scaduto.

**R3 · Niente richiesta tardiva (decisione di Mauro).** La richiesta di accettazione tardiva non esiste più:
- nessuna rotta pubblica la riceve;
- la pagina pubblica non offre di mandarla;
- Mauro non ha più una rotta o uno strumento del connettore per approvarla o rifiutarla.

Chiamare le vecchie rotte `richiesta-tardiva` (pubblica) e `tardiva` (admin) non cambia nulla nel database e non manda email. L'elenco degli strumenti del connettore non contiene `gestisci_accettazione_tardiva`.

**R4 · Chiuso resta chiuso.** Su un preventivo accettato o rifiutato il cliente non può più accettare né rifiutare, né dal link né dal portale. La risposta è un errore, lo stato e i dati di chi ha accettato non cambiano e non parte nessuna email.

**R5 · Solo Mauro riapre.** Mauro (admin) può rimettere un preventivo chiuso a `inviato` (reset). Dopo il reset il cliente può di nuovo accettare o rifiutare, alle stesse regole di R1 e R2. Senza sessione admin il reset è rifiutato.

**R6 · Una decisione sola.** Se arrivano insieme più richieste su uno stesso preventivo inviato (due accettazioni, oppure un'accettazione e un rifiuto), ne riesce **una sola**. Lo stato finale è quello della richiesta riuscita, e le email partono una volta sola.

**R7 · Email all'accettazione.** Quando un preventivo viene accettato, in qualunque modo, partono esattamente due email:
- una conferma all'**email della scheda cliente** del preventivo (decisione di Mauro: non all'email dichiarata da chi accetta dal link);
- un avviso a Mauro.

Nome ed email dichiarati da chi accetta dal link restano registrati nel preventivo come firmatario. Se la scheda non ha un'email valida (NULL, vuota o di soli spazi), la conferma va a `cliente_email` del preventivo; l'avviso a Mauro parte sempre (decisione di Mauro, secondo giro, risposta 1).

**R8 · Rifiuto.** Il cliente rifiuta dal portale, solo per un preventivo inviato, non scaduto e della sua scheda. Lo stato diventa `rifiutato`.

**R9 · Stato valido.** Lo stato di un preventivo è sempre uno dei valori ammessi nel contratto. Una modifica admin con uno stato non ammesso è rifiutata e non cambia nulla.

## B. Link pubblici

**R10 · Link nuovi lunghi (decisione di Mauro).** Ogni preventivo nuovo ha un token di almeno 22 caratteri. Due preventivi non hanno mai lo stesso token. I preventivi che esistono già tengono il loro token.

**R11 · Scadenza del link (decisione di Mauro).** Il link pubblico di un preventivo chiuso smette di funzionare **30 giorni dopo la chiusura**. La data di chiusura è quella dell'accettazione o del rifiuto. Dopo:
- la pagina pubblica non si apre (non trovata);
- le rotte pubbliche con quel token rispondono come per un token inesistente.

Entro i 30 giorni la pagina si apre in sola lettura. Un preventivo inviato o scaduto, quindi non chiuso, non perde il link. Dopo un reset (R5) il link torna a funzionare.

Esempi:
- accettato 29 giorni fa: si apre;
- accettato 31 giorni fa: non si apre;
- rifiutato 31 giorni fa, poi reset: si apre.

## C. Portale

**R12 · Ognuno vede solo la sua scheda (decisione di Mauro).** Nel portale un cliente vede solo i preventivi, le fatture (anche il PDF) e le richieste legati alla sua scheda. Due schede con la stessa partita IVA **non** si vedono a vicenda.

Invariante: per ogni coppia di schede diverse A e B, nulla di ciò che vede A appartiene a B.

**R13 · Link d'accesso monouso.** Il link d'accesso al portale apre una sessione **una volta sola**: il secondo uso dello stesso link è rifiutato. Il link non apre una sessione se il portale della scheda è disattivato o se la scheda non esiste più.

**R14 · Uscita e disattivazione chiudono la sessione.** Dopo l'uscita dal portale, una sessione aperta prima (lo stesso cookie, copiato) non vale più. Lo stesso succede se Mauro disattiva il portale della scheda: le sessioni già aperte smettono di valere.

## D. Schede cliente (admin)

**R15 · Unione: passa tutto (decisione di Mauro).** Quando Mauro unisce la scheda S (che sparisce) nella scheda D (che resta), passano a D tutti i preventivi, le fatture, gli intestatari, i canoni, gli interventi, i lavori e le richieste di S. Poi S non esiste più.

Invariante: dopo l'unione nessuna riga di nessuna tabella punta all'id di S.

L'unione è tutto o niente: se fallisce a metà, S e D restano come prima. Unire una scheda con sé stessa, o con una scheda che non esiste, è rifiutato e non cambia nulla.

**R16 · Cancellazione (decisione di Mauro).**
- Una scheda con almeno una fattura, o un pagamento di una sua fattura, **non si cancella**: la richiesta è rifiutata con un messaggio che dice perché, e non cambia nulla.
- Una scheda senza fatture si cancella insieme a tutto ciò che è suo (preventivi, canoni, interventi, lavori, richieste).

Invariante: dopo una cancellazione riuscita nessuna riga punta all'id cancellato.

**R17 · Solo l'admin.** Unione, cancellazione, reset e modifica di un preventivo senza sessione admin sono rifiutati con 401 e non cambiano nulla.


## E. Risposte alle domande del primo giro (decisione di Mauro, 02/12/2026)

Valgono come requisiti. Il numero è quello della domanda in `domande.md` del primo giro.
## Generali
1. **fast-check** non è installato e uno strumento nuovo richiede l'ok di Mauro: per le invarianti si usano cicli su casi generati nel test.
2. I rifiuti restano «qualunque 4xx», tranne il 401 di R17 e il 404 di R16 (punto 40). Codici più precisi legherebbero i test a dettagli che Mauro non ha deciso.

## A. Ciclo di vita
3. Un preventivo si accetta fino alla fine del giorno di scadenza, con il calendario di Roma (Europe/Rome).
4. Senza scadenza non scade mai.
5. Nome, cognome ed email sono obbligatori; l'email deve avere un formato valido; un campo fatto solo di spazi conta come vuoto.
6. Accettando dal portale, il firmatario è il cliente della scheda: nome ed email della scheda, cognome vuoto.
7. «Dice che è scaduto»: la pagina passa `scadutoAlServer === true`.
8. Le rotte `richiesta-tardiva` e `tardiva` si tolgono. Nei test: l'import dinamico fallisce, oppure la rotta risponde 4xx. In ogni caso nulla cambia e nessuna email parte.
9. La prop `richiestaInviata` sparisce (`undefined`) o vale sempre `false`.
10. Le `richiesta_tardiva` già salvate restano nel database, ma l'app non le usa più.
11. Un preventivo `archiviato` è **chiuso** come accettato e rifiutato: il cliente non può accettarlo né rifiutarlo; il link scade 30 giorni dopo l'archiviazione (la data dell'ultima modifica di stato, `updated_at`); solo Mauro lo riapre con il reset.
12. Reset: `{ accettazione: true }` riapre il preventivo. `{}` è rifiutato (4xx). `{ aperture: true }` da solo cancella le aperture e non cambia lo stato.
13. Il reset **sposta la scadenza**: la nuova scadenza è oggi più la durata originale (scadenza meno data di creazione); un preventivo senza scadenza resta senza. Dopo il reset il cliente può accettare anche se la vecchia scadenza era passata. La risposta del reset riporta la nuova scadenza in `nuova_scadenza`.
14. Il reset di un preventivo già `inviato` non fa nulla e risponde 200.
15. Il reset cancella `accettato_at`, i dati del firmatario e `rifiutato_at`.
16. La richiesta che perde la corsa riceve lo stesso rifiuto di R4 (4xx).
17. Se Resend non risponde, l'accettazione resta valida, l'errore si registra in `conferma_email_errore` e non si riprova da soli.
18. Preventivo senza scheda: la conferma va a `cliente_email` del preventivo, cioè l'indirizzo a cui Mauro l'ha mandato. L'avviso a Mauro parte comunque.
19. Un'email della scheda vuota o fatta di spazi vale come «nessuna email»: si usa `cliente_email` del preventivo, come al punto 18.
20. Al rifiuto dal portale parte **un solo avviso a Mauro**; al cliente nessuna email. Il rifiuto non porta un motivo.
21. `stato: null` o assente: lo stato non cambia.
22. Se Mauro mette lo stato a mano, si scrive la data (`accettato_at` o `rifiutato_at`), che vale per R11, e non parte nessuna email.

## B. Link pubblici
23. Token solo con caratteri `[A-Za-z0-9_-]`, almeno 22, senza lunghezza massima.
24. 30 giorni = 30 × 24 ore dalla data di chiusura. Fino a quel momento compreso il link funziona.
25. Un preventivo chiuso senza data (dato vecchio) non perde il link.
26. Entro i 30 giorni il PDF pubblico e le visite funzionano.

## C. Portale
27. Decide `cliente_id` della fattura: chi ha la fattura con `cliente_id` = B è B, anche se l'intestatario o il preventivo sono di A.
28. Una fattura con `cliente_id` NULL e intestatario della scheda A è di A: l'intestatario è legato alla scheda.
29. Le fatture vecchie legate solo per P.IVA si collegano alla scheda una volta, con uno script prima di andare in produzione: fuori dai test di questo collaudo. Nei test vale R12: una fattura con `cliente_id` NULL e senza intestatario della scheda non la vede nessuno.
30. Un link d'accesso nuovo non annulla quelli vecchi. Ogni link vale una volta e al massimo 7 giorni.
31. Un link usato mentre il portale è disattivato non viene consumato: vale ancora finché non scade.
32. L'uscita chiude solo la sessione di quel cookie.
33. Riattivando il portale, le sessioni aperte prima della disattivazione non tornano a valere.

## D. Schede cliente
34. Se entrambe le schede hanno un canone, l'**unione è rifiutata** con un messaggio (4xx) e non cambia nulla.
35. `source_id` come stringa (`"12"`): rifiutato (4xx).
36. Dopo l'unione, le sessioni del portale aperte da S non valgono più.
37. Cancellando una scheda si cancellano anche le visite dei suoi preventivi e i suoi intestatari.
38. Se una fattura di un'altra scheda punta a un preventivo della scheda da cancellare, la cancellazione è rifiutata.
39. Il messaggio di rifiuto contiene la parola «fatture».
40. La cancellazione di una scheda che non esiste risponde 404.
41. Sì: cancellazione di un preventivo, invito al portale, creazione di schede e di preventivi senza admin rispondono 401.


## F. Risposte alle domande del secondo giro (decisione di Mauro, 03/12/2026)

Valgono come requisiti. Il numero è quello della domanda in `domande.md` del secondo giro.

1. **R7 contro risposte 18-19.** È una contraddizione nei requisiti scritti dal giudice. Vale la regola più semplice: la conferma va all'email della scheda se è valida, altrimenti a `cliente_email` del preventivo, anche quando l'email della scheda è NULL. La frase di R7 «se la scheda non ha un'email, la conferma non parte» va sostituita.
2. Se l'avviso a Mauro non parte, l'errore va nel registro del server e non in una colonna. L'accettazione resta valida.
3. Se la conferma non parte, la rotta risponde comunque `200 { ok: true }`.
4. Accettando dal portale, `accettato_email` è l'indirizzo a cui va la conferma (vedi punto 1).
5. «Cognome vuoto»: vanno bene sia `''` sia NULL.
6. `ugo@esempio` è rifiutato: il dominio deve contenere un punto.
7. Nome, cognome ed email si salvano senza gli spazi all'inizio e alla fine.
8. Un `motivo` mandato lo stesso si ignora e il rifiuto riesce.
9. Con `{ aperture: true }` da solo la scadenza resta com'è, e `aperture_cancellate` è il numero esatto delle aperture cancellate.
10. `nuova_scadenza` ha il formato `'AAAA-MM-GG'`.
11. Rimettendo a mano lo stato a `inviato` si cancellano le date e il firmatario, come nel reset. Mettendo `archiviato` si aggiorna `updated_at`.
12. `stato: null` lascia lo stato com'è; gli altri campi della stessa modifica si salvano.
13. Dopo l'unione le sessioni del portale aperte da D restano valide.


## G. Risposte alle domande del terzo giro (decisione di Mauro, 03/12/2026)

Valgono come requisiti. Il numero è quello della domanda in `domande.md` del terzo giro.

1. Se fallisce solo l'avviso a Mauro, la rotta risponde comunque `200 { ok: true }`.
2. `ugo@esempio.`, `ugo@.esempio.test` e `ugo@esempio..test` sono rifiutati: il dominio non comincia né finisce con un punto e non ha due punti di fila.
3. Rimettendo a mano lo stato a `inviato`, la scadenza si sposta come nel reset (risposta 13).
4. Sia rimettendo a mano lo stato a `inviato` sia con il reset si cancellano anche `accettato_ip`, `accettato_ua`, `conferma_email_at` e `conferma_email_errore`.
5. Con `{ aperture: true }` da solo, il reset risponde con `accettazione_azzerata: false` e `nuova_scadenza: null`.


## H. Risposte alle domande del quarto giro (decisione di Mauro, 03/12/2026)

1. Il reset con `{ accettazione: true }` su un preventivo chiuso (accettato, rifiutato o archiviato) risponde `accettazione_azzerata: true` e la nuova scadenza; su un preventivo già `inviato` risponde `accettazione_azzerata: false` e `nuova_scadenza: null`.
2. Rimettere a mano `inviato` su un preventivo già `inviato` non cambia nulla, come il reset (risposta E14).
3. Mettendo a mano `archiviato` si aggiorna solo `updated_at`: scadenza, firmatario, `accettato_at` e colonne della conferma restano come sono.
