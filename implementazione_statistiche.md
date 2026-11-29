Piano d'azione suddiviso in 4 fasi incrementali (dalla massima resa operativa con minimo impatto fino alle analisi storiche avanzate), progettato per mantenere la sincronia tra TaskTracker.html, TaskTracker_AdminSetup.html, views.js, app.js e style.css.

Fase 1 — Filtro Temporale Fine & Confronto Periodo
Filtro Periodo (#stats-period) accanto a #stats-year e #stats-sec
UI (entrambi gli HTML): aggiungere <select id="stats-period"> con opzioni: Tutto il periodo, Trimestri (Q1, Q2, Q3, Q4), Mesi (01–12) e opzionalmente Personalizzato (Da–A) con due <input type="date"> visibili solo se selezionato.
Logica (views.js / app.js): collegare change a renderStats(). Estrarre una funzione helper unica matchesStatsDateFilter(t, year, period, from, to) riusando la stessa data di riferimento già usata da renderStats() (t.date se coerente con l'anno, altrimenti t.insDate o t.createdAt), così tutti i KPI e grafici restano allineati.
Confronto Periodo su Periodo: nella KPI Totale Pratiche e Completate, calcolare lo stesso sottoinsieme sul periodo precedente (anno precedente se è selezionato l'anno intero, trimestre/mese precedente se filtrato) e mostrare un delta sintetico nel sottotitolo (es. +18% vs 2025 o vs Q1).
Edge case: con "Tutti gli Anni" selezionato in #stats-year, disabilitare o ignorare il confronto anno-su-anno e il filtro trimestre/mese (o aggregare per trimestre/mese trasversale con etichetta chiara).
Fase 2 — Matrici Incrociate (Output e Catena Approvativa)

Tabella compatta Sezione × Tipologia

UI (entrambi gli HTML + style.css): aggiungere un pannello a tutta larghezza (.chart-panel full-span in .stats-charts-grid) sotto i grafici principali, con tabella compatta e supporto stampa/dark mode.
Dati (views.js): righe = VALID_SECTIONS (NATO, UE, ONU, FOI, Ufficio) + riga finale Totale Ufficio OI; colonne = TIPI_ORDER (Appunto, Coordinazione, Briefing, Schede, Flash Card, Dossier, Altro) + colonna Totale.
Celle: mostrare completate / totale (o solo il totale evidenziato con sottotesto completate) usando esattamente subset già filtrato per anno/periodo/stato, così resta coerente con i filtri attivi in toolbar.
Interazione rapida (opzionale): click su una cella imposta #stats-sec e #stats-tipo per drill-down immediato, o tooltip con dettaglio attive/completate/annullate.

Tabella compatta Sezione × Livello Approvativo (dest)

UI & Dati: stesso componente tabella (riusando lo stile della matrice sopra) con righe = VALID_SECTIONS + Totale, colonne = APPROVERS_LIST normalizzati tramite normalizeApprover(t.dest).
Valore aggiunto: permette di vedere immediatamente quante pratiche di ogni sezione salgono a SCa.SMD, Ca.SMD, CR, UG, ecc.
Fase 3 — Qualità, Urgenze & Colli di Bottiglia sui Tempi

Scomposizione Tempo Medio Evasione (per Tipologia e per Approvatore)

Dati (views.js): estendere il ciclo subset.forEach già presente in renderStats() (che calcola evasionSum/evasionCount) accumulando medie separate per t.tipo || 'Altro' e normalizeApprover(t.dest).
UI: piccolo pannello a due colonne (analogo a .split-2 di Livelli Approvativi & Tipologie) con barre orizzontali ordinate per durata media in giorni (gg) e conteggio pratiche analizzate (n=...) accanto al valore (per evitare medie fuorvianti con 1–2 casi).

Monitoraggio Giacenza Attuale PCN (pratiche aperte ora)

Dati (views.js): per i task in subset con t.pcnOut && !t.pcnIn && !isClosedStatus(t.status), calcolare i giorni di attesa (oggi - pcnOut) suddivisi per t.sec, conteggiando quante sono fuori, la media giorni corrente e la pratica ferma da più giorni (codice + giorni).
UI: estendere la card Giacenza Media Prot./PCN o aggiungere un mini-pannello dedicato con ripartizione per sezione (NATO, UE, ONU, FOI, Ufficio).

Distribuzione per Priorità (prio), Classifica (classif) e Puntualità per Sezione

Priorità & Classifica: aggiungere un pannello .split-2 (stesso pattern visivo esistente) con distribuzione per t.prio (Critica / Flash, Urgente, Ordinario, Bassa, gestendo eventuali legacy Alta/Media) e t.classif.
Puntualità per Sezione: raggruppare i contatori punctBase / onTimeCount per t.sec oltre al dato globale, distinguendo tra:
Puntualità su chiuse (% entro t.date)
Scadute ancora aperte (evaluateTask(t).code === 'EXP').
Fase 4 — Tempo di Permanenza per Stato (da Audit Log)
Analisi Tempi di Attraversamento Workflow (Lavorazione vs Coordinazione vs Approvazione)
Fonte dati (app.js / storage.js): leggere l'array logs (assicurandosi che venga sincronizzato su apertura della vista Statistiche in storageMode === 'fs' se vuoto, come già fatto in openModal per la tab Cronologia).
Logica di parsing: filtrare i log per i task in subset tramite tag [code] o id, estrarre le transizioni Stato: X → Y ordinate cronologicamente per l.ts, e misurare la durata tra uno stato e il successivo raggruppandola in 3 macro-fasi:
Lavorazione interna (In lavorazione)
Coordinazione (Coord. int., Coord. area SCa, Coord. extra SCa)
Catena approvativa (In approv.*)
Limite noto da esplicitare in UI: le pratiche importate da CSV/Excel o precedenti all'introduzione dei log di cambio stato non hanno transizioni complete; mostrare quindi chiaramente il numero di pratiche con tracciamento completo su cui è calcolata la media (su N pratiche tracciate).
Ordine consigliato di esecuzione e verifica
Ordine di implementazione: Fase 1 → Fase 2 → Fase 3 → Fase 4 (ogni fase è rilasciabile e usabile indipendentemente senza toccare la persistenza dei dati).
Stampa / PDF (@media print in style.css): verificare dopo ogni fase che le nuove tabelle e griglie non vengano troncate in stampa orizzontale/verticale (break-inside: avoid sulle .chart-panel e tabelle compatte).
Coerenza HTML: replicare ogni modifica DOM sia su TaskTracker.html che su TaskTracker_AdminSetup.html.
Controllo sintassi & dati limite: testare con node --check su views.js/app.js e verificare manualmente il comportamento con 0 pratiche, pratiche annullate, task importati senza completedAt/insDate e filtro "Tutti gli Anni".
