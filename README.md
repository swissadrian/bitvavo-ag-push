# Crypto Handel Bitvavo

Prüft alle 5 Minuten die **USDC-Märkte** auf Bitvavo mit mehr als 50'000 $ Volumen am letzten Tag **und** mehr als 1 Mio. $ in den letzten 30 Tagen (Stand November 2026: ETH, XRP, BTC, SOL, ADA). Gehandelt wird gegen USDC, weil die Gebühr dort 0,05 % statt 0,25 % beträgt. Positionen, die noch in EUR-Märkten gekauft wurden, bleiben in EUR und werden weiter überwacht, bis sie verkauft sind. So bleiben kleine Coins mit wenig Handel draussen. Er trainiert das gleiche Lernmodell wie die Radar-App und schickt per ntfy eine Push-Nachricht aufs Handy:

- bei jedem **neuen** Kauf-Signal (Standard: nur «Starker Kauf»)
- bei Verkaufsempfehlungen für deine Coins: Stop erreicht, Ziel erreicht, Modell negativ, stark überkauft

Die Bitvavo-Gebühr (0,05 % pro Kauf und Verkauf in USDC-Märkten) ist im Lernmodell eingerechnet. Jedes Signal wird nur einmal gemeldet. Ändert es sich, kommt eine neue Meldung.

## Einrichten

1. Lege auf github.com ein neues Repository an, zum Beispiel `bitvavo-bot`. Wähle **Public**: GitHub Actions ist für öffentliche Repositories unbegrenzt gratis. Deine Positionen und dein ntfy-Kanal liegen in Secrets und sind für niemanden sichtbar.
2. Lade die Dateien hoch: `bot.mjs`, `README.md` und `.github/workflows/signale.yml`. Der Ordnerpfad muss genau so heissen.
3. Gehe zu **Settings → Secrets and variables → Actions → New repository secret** und lege das Secret `NTFY_TOPIC` an: dein ntfy-Kanal (geheim halten). Mehr braucht es nicht. Deine Käufe trägst du über die App oder ntfy ein (siehe unten).
4. Optional unter dem Reiter **Variables**:
   - `TF`: `15m`, `1h` (Standard) oder `4h`
   - `MIN_LEVEL`: `2` = nur Starker Kauf (Standard), `1` = ab Kauf
5. Starte den Bot im Tab **Actions** über «Bitvavo Signale» → **Run workflow** einmal von Hand. Danach läuft er ununterbrochen und prüft alle 5 Minuten.

## Käufe und Verkäufe eintragen (ohne Secret)

Der Bot liest deine Käufe über den ntfy-Kanal `<dein Kanal>-cmd`. Zwei Wege:

- **Radar-App:** Im Coin unter «Meine Position» einen Betrag wählen (50, 100, 150, 200 $ oder ein eigener Betrag). Die App berechnet die Stückzahl inklusive Gebühr (0,05 % in USDC-Märkten, 0,25 % bei alten EUR-Positionen) und rundet auf die bei Bitvavo erlaubten Nachkommastellen. Beim Kauf ist der Betrag das, was du insgesamt zahlst. Beim Verkauf ist er das, was du nach der Gebühr erhältst. Möglich sind auch «Alles», Nachkaufen (mit Durchschnittspreis) und Teilverkäufe. Die App schickt alles automatisch an den Bot, sofern dort derselbe ntfy-Kanal eingetragen ist.
- **ntfy-App:** Den Kanal `<dein Kanal>-cmd` abonnieren und eine Nachricht senden:
  - `kauf BTC 61500 0.02` (Coin, Kaufpreis, Menge optional). Bei bestehender Position mit Menge gilt das als Nachkauf.
  - `verkauf BTC 63000` verkauft alles, `verkauf BTC 63000 0.01` nur einen Teil.
  - `liste` zeigt alle Positionen mit Ergebnis nach Gebühren und aktueller Empfehlung.

Der Bot bestätigt jede Eingabe beim nächsten Lauf per Push, mit Einsatz, Erlös und Ergebnis nach Gebühren. Stop und Ziel berechnet er aus der Volatilität. Danach meldet er sich, wenn du verkaufen solltest. Ab dann sichert ein nachlaufender Stop deine Gewinne.

Die Positionen speichert der Bot **verschlüsselt** im Branch `logs` (`zustand.enc`). Schlüssel ist dein ntfy-Kanal: Ohne ihn kann niemand die Datei lesen. Änderst du den Kanal, beginnt der Bot mit leerem Bestand.

## Papierhandel (Probelauf für den Handel über die API)

Der Bot handelt simuliert und ohne echtes Geld so, wie er es über die Bitvavo-API täte. Seit dem 4.11.2026 in USDC: Bei jedem neuen «Starker Kauf» kauft er für 100 $ (Startkapital 1'000 $, höchstens 10 Positionen gleichzeitig), Gebühr 0,05 %. Verkauft wird nach Plan: Stop-Loss, nachziehender Stop, Ziel, Verkaufssignal oder spätestens nach der Haltedauer. Geprüft wird Minute für Minute anhand der 1-Minuten-Kerzen.

Zwei Varianten laufen parallel:
- **Limit-Orders:** Kauf zum Geldkurs mit 0,15 % Gebühr. Die Order verfällt nach 15 Minuten, wenn der Kurs nicht hinkommt. Verkauf am Ziel ebenfalls per Limit.
- **Marktorders:** Kauf zum Briefkurs und Verkauf sofort, jeweils mit 0,25 % Gebühr.

Der Stop-Loss ist in beiden Varianten eine Marktorder. Alle Trades stehen in `papier/JJJJ-MM.csv`, die Übersicht in `analyse/papier.json`. Die Radar-App zeigt beide Varianten neben deinen eigenen Trades seit dem Start.

## Lernen aus 12 oder 24 Monaten

Einmal täglich lädt der Bot die Stundenkerzen der letzten 24 Monate aller Coins der Beobachtungsliste. Beim ersten Mal sind das etwa 14 Abfragen pro Coin, danach nur noch das Neue. Daraus trainiert er das Modell und veröffentlicht es in `analyse/modell.json`. Die 5-Minuten-Läufe und die Radar-App (bei 1h) verwenden dieses Modell.

Einmal pro Woche vergleicht der Bot, ob 12 oder 24 Monate Lerndaten bessere Vorhersagen liefern. Beide Varianten werden auf denselben jüngsten 3 Monaten getestet, die keine von beiden kannte. 24 Monate werden nur genutzt, wenn sie spürbar besser abschneiden (Ergebnisse in `analyse/lernfenster.csv`). Mehr Geschichte heisst nicht automatisch bessere Vorhersagen, weil sich Märkte verändern.

Der Bot hält dabei Abstand zu Bitvavos Limit von 1000 Abfragen pro Minute und bremst automatisch, wenn es knapp wird.

## Trade-Aufbau: automatisch nach Gebühren optimiert

Einmal pro Woche testet der Bot 108 Varianten auf dem gewählten Lernzeitraum (12 oder 24 Monate) aller Märkte: Stop-Abstand (1–3 ATR, mindestens 0 / 1,5 / 2,5 % vom Kurs), Ziel (1,5 / 2 / 3 × Risiko) und Haltedauer (8 / 24 / 48 h). Bewertet wird jeweils der unbekannte Testzeitraum nach Abzug von 0,25 % Gebühr pro Kauf und Verkauf. Der beste Aufbau gilt ab dann für Bot und Radar-App. Ergebnisse stehen im Branch `logs` unter `analyse/`.

Zu enge Stops verlieren schon durch die Gebühren. Ein Stop von 1 ATR auf dem 1h-Chart liegt oft nur etwa 0,5 % entfernt, so viel kosten auch Kauf und Verkauf zusammen. Stablecoins wie USDC oder EURC werden nicht analysiert.

## Merkmale: bisher gegen erweitert

Das Modell lernt aus 16 Basis-Merkmalen: EMA-Trend, RSI, MACD, Bollinger, Volumenspitze, Momentum und Volatilität. Dazu gibt es 14 erweiterte Merkmale, angelehnt an verbreitete TradingView-Werkzeuge:

- **24h-VWAP:** Abstand des Kurses zum volumengewichteten Durchschnittspreis.
- **ADX:** Trendstärke und Trendrichtung.
- **Relatives Volumen:** 24h-Volumen im Vergleich zum Schnitt der 7 Tage davor.
- **Ausbrüche:** Abstand zum 24h-Hoch und Ausbruch über das 7-Tage-Hoch.
- **Bitcoin-Marktlage:** 24h-Veränderung von Bitcoin und ob Bitcoin über seiner EMA 50 liegt.
- **Tageszeit:** Europa-, US- und späte Session.
- **Kombinationen:** Rücksetzer im Aufwärtstrend, Ausbruch mit Volumen, Coin und Bitcoin beide im Aufwärtstrend.

Einmal pro Woche vergleicht der Bot beide Varianten auf denselben unbekannten Testdaten aus dem gewählten Lernzeitraum, nach Gebühren. Die erweiterte Variante wird nur genutzt, wenn sie spürbar besser abschneidet (Ergebnisse in `analyse/merkmale.csv`). Die Radar-App übernimmt die Wahl automatisch.

## Zusätzliche Daten: Orderbuch, Stimmung, CoinGecko

Die Kurse im Logbuch sind eine Kopie dessen, was Bitvavo jederzeit wieder liefert. Für die Vorhersage bringen sie deshalb nichts Neues. Zusätzlich sammelt der Bot bei jedem Lauf Daten, die man später **nicht** mehr abrufen kann:

- **Orderbuch** je Coin: Spread, Markttiefe ±1 % und ±2 % in der Handelswährung (Kauf- und Verkaufsseite), Ungleichgewicht zwischen Kauf- und Verkaufsaufträgen.
- **Marktstimmung:** Fear & Greed, Gesamt-Marktkapitalisierung und ihre 24h-Veränderung, BTC- und ETH-Dominanz, die Trending-Liste von CoinGecko.
- **Fear & Greed im Vergleich:** einmal pro Tag die Werte von Alternative.me, CoinMarketCap (öffentlicher Zugang ohne Schlüssel) und CoinGecko in `stimmung/fng-taeglich.csv`. Nur zur Beobachtung, ohne Einfluss auf den Handel; die Datei wird nie ausgedünnt (etwa 20 KB pro Jahr).

Jede Woche prüft der Bot jede Merkmalgruppe einzeln: einmal mit, einmal ohne, auf denselben unbekannten Testdaten nach Gebühren. Eine Gruppe wird nur genutzt, wenn sie die Vorhersage spürbar verbessert. Fear & Greed gibt es rückwirkend seit 2018, das wird sofort geprüft. Orderbuch und CoinGecko werden ab 90 gesammelten Tagen geprüft. Bis dahin steht in `analyse/merkmale.csv` «wartet (x/90 Tage)».

## Trendfolge-Test (Tageskerzen)

Einmalig rechnet der Bot nach, wie langsame Trendfolge seit 2019 abgeschnitten hätte. Er handelt nur Käufe, ohne Hebel und ohne Short. Gekauft und verkauft wird zum Eröffnungskurs des Folgetags. Die Kosten betragen 0,25 % plus den halben Spread je Coin. Verglichen werden:
- **Bitcoin halten**
- **Bitcoin mit Trendfilter:** halten, solange der Tagesschluss über dem Durchschnitt der letzten 25, 50 bzw. 100 Tage liegt, sonst Euro.
- **Top 5 mit Trendfilter:** die 5 Coins mit dem meisten Umsatz, wöchentlich geprüft, 20 % pro Coin. Durchschnitt 25, 50 bzw. 100 Tage.
- **Top 10 halten:** die 10 Coins mit dem meisten Umsatz, jeden Monat neu gewählt.
- **Top 10 mit Trendfilter:** dieselben 10 Coins, wöchentlich geprüft, 10 % pro Coin. Durchschnitt 50, 100 bzw. 200 Tage.

Jede Strategie wird zweimal gerechnet: mit den Gebühren der EUR-Märkte (0,25 %) und mit denen der USDC-Märkte (0,05 %). Der Wechselkurs EUR/USD ist dabei nicht berücksichtigt.
- **Sparplan:** jeden Monat 100 € in Bitcoin.

Alle Durchschnitte werden gezeigt und nicht der beste ausgewählt, damit das Ergebnis nicht geschönt ist. Ergebnis in `analyse/trendtest.json`. Coins, die Bitvavo inzwischen gestrichen hat, fehlen in der Rechnung. Das macht das Ergebnis eher etwas zu gut.

## Logbuch

Alles liegt im Branch **logs** (oben links von «main» auf «logs» umschalten). Zeiten in UTC. Je älter die Daten, desto gröber werden sie gespeichert:

| Alter der Daten | Kurse (Open, High, Low, Close, Volumen) | Signale je Markt |
|---|---|---|
| bis 30 Tage | 1 Minute · `kurse/1m/` | jeder Lauf (≈ 5 Min) · `signale/lauf/` |
| 30 Tage bis 3 Monate | 5 Minuten · `kurse/5m/` | 1 Stunde · `signale/1h/` |
| 3 bis 6 Monate | 30 Minuten · `kurse/30m/` | 1 Stunde |
| 6 Monate bis 1 Jahr | 1 Stunde · `kurse/1h/` | 1 Stunde |
| 1 bis 3 Jahre | 24 Stunden · `kurse/24h/` | 24 Stunden · `signale/24h/` |
| älter als 3 Jahre | gelöscht | gelöscht |

Orderbuch (`orderbuch/`) und Stimmung (`stimmung/`) werden wie die Signale gespeichert: jeder Lauf bis 30 Tage, dann stündlich bis 1 Jahr, dann täglich bis 3 Jahre.

Dazu kommen `laeufe/` mit einer Zusammenfassung pro Lauf und `meldungen/` mit den gesendeten Kauf-Signalen. Beides wird nach 3 Jahren gelöscht.

Die neuesten Daten liegen in Stundendateien (`JJJJ-MM-TT-HH.csv`), ältere in gepackten Tagesdateien (`.csv.gz`). Die 1-Minuten-Werte stammen direkt von Bitvavo und sind deshalb lückenlos, obwohl der Bot nur etwa alle 5 Minuten läuft. Der Branch wird jedes Mal als einzelner Commit ohne Verlauf gespeichert, sodass gelöschte Daten wirklich keinen Platz mehr belegen.

**Platz:** rund 2 MB pro Markt (inklusive Orderbuch), und das bleibt stabil, weil Altes laufend verdichtet und gelöscht wird. Bei 150 Märkten sind das etwa 250 MB, bei 250 Märkten etwa 400 MB. GitHub empfiehlt Repositories unter 1 GB. Die Anzahl Märkte steht in `laeufe/` (Spalte `maerkte`).

Verkaufsmeldungen und deine Positionen werden nicht im Klartext geloggt, weil das Repository öffentlich ist.

## Gut zu wissen

- Beim ersten Lauf kommen alle aktuell aktiven Kauf-Signale auf einmal, höchstens 4 einzeln und der Rest zusammengefasst.
- Die Radar-App läuft unter https://swissadrian.github.io/bitvavo-ag-push/ (Ordner `docs/`).
- Takt: Ein Durchgang läuft knapp 6 Stunden und prüft darin alle 5 Minuten (`run-loop.sh`). Danach startet er selbst den nächsten. Der GitHub-Zeitplan (alle 30 Minuten) ist nur die Reserve, falls die Kette abreisst. Im Tab Actions siehst du deshalb nur etwa 4 Einträge pro Tag, jeder mit rund 70 Läufen.
- Neue Bot-Versionen übernimmt der laufende Durchgang sofort. Änderungen am Workflow selbst gelten erst ab dem nächsten Durchgang.
- Bei öffentlichen Repositories pausiert GitHub geplante Läufe nach 60 Tagen ohne Commit. Dann einfach eine kleine Änderung committen, zum Beispiel in dieser README.
- Fällt der Datenabruf aus, kommt eine Fehlermeldung und eine Entwarnung, sobald es wieder läuft.
- Das ist keine Anlageberatung. Setze immer einen echten Stop-Loss bei Bitvavo.

## USDC-Test (Top 5 mit Trendfilter 50 Tage)

Einmalig gerechnet (`analyse/usdctest.json`): nur Coins, die gegen USDC mit mehr als 50'000 $ am Tag gehandelt werden, Kosten 0,05 % plus halber Spread aus dem USDC-Orderbuch, Kurse in US-Dollar mit dem EZB-Kurs EUR/USD, Umtausch EUR→USDC 0,10 % am Anfang und Ende, Ergebnis zusätzlich in Franken (EZB-Kurs EUR/CHF). Zur Kontrolle der Empfindlichkeit: 40, 50 und 60 Tage und jeder Wochentag als Umschichttag.

Befehle an den Bot (ntfy-Kanal mit `-cmd`): `kauf BTC-USDC 71500 0.02`, `verkauf BTC-USDC 73000`, `verkauf BTC-USDC 73000 0.01`, `liste`. Ohne `-USDC` gilt der EUR-Markt (alte Positionen).

## Automatik: Top 5 mit Trendfilter 50 Tage (gegen USDC)

**Regeln:** 1000 € werden in USDC getauscht. 5 % bleiben als Reserve in USDC, je 19 % gehen in die 5 grössten Coins nach Marktkapitalisierung (CoinGecko), die auf Bitvavo einen liquiden USDC-Markt haben (> 50'000 $ am Tag, > 1 Mio. $ in 30 Tagen). Ein Coin wird nur gehalten, solange sein letzter Tagesschluss über dem 50-Tage-Durchschnitt liegt. Sonst bleibt sein Anteil in USDC.

**Gewicht je Coin (seit 13.12.2026):** 95 % werden auf die handelbaren Coins der Liste verteilt, mindestens auf 4 Plätze: bei 5 Coins je 19 %, bei 4 Coins je 23,75 %, bei 3 oder weniger höchstens 23,75 % (Kaufgrenze 25 %). Rückwärtstest mit Marktampel (`universum_test=1`): nur die 4 USDC-Coins mit leerem 5. Platz +25,8 % pro Jahr ab 2022, verteilt +30,2 % (Rückgang −33 % statt −27 %). Ausweichen auf EUR-Märkte (`eur_test=1`) brachte seit 2022 weniger (+25,9 %) bei dreifachen Gebühren und wurde nicht eingebaut.

**Halte-Regel für die Liquidität (seit 13.12.2026):** Neu in die Liste kommt ein Coin nur mit > 50k $ am letzten Tag und > 1 Mio. $ in 30 Tagen. Ein Coin, der schon in der Liste oder im Kassenbuch ist, bleibt drin, solange die 30 Tage reichen. So wird er nicht verkauft, nur weil ein ruhiger Tag unter 50k $ fiel.

**Demo mit echtem Kontowert (seit 13.12.2026):** «auto demo konto» setzt das Demo-Konto neu auf den aktuellen Gesamtwert des Bitvavo-Kontos (nur gelesen, abzüglich Umtausch). Weil der Betrag echt ist, liegen die Demo-Daten dann verschlüsselt im Logbuch, wie im Live-Betrieb. «auto demo» bzw. «auto papier» startet wieder mit 1000 € und unverschlüsselt. Einmalige Befehle (nur `demo-konto`, `status`, `test`) können auch über `befehle/einmalig.json` mit neuer `id` ausgelöst werden.

**Marktampel (seit 13.12.2026):** Zusätzlich muss BTC über seinem 100-Tage-Durchschnitt schliessen (Tageskerzen BTC-USDC, ersatzweise BTC-EUR). Ist die Ampel rot, hält die Automatik keinen Coin, alles bleibt in USDC. Kann die Ampel nicht berechnet werden, handelt der Bot an diesem Tag nicht. Ein Wechsel der Ampel wird per Push gemeldet. Begründung: Rückwärtstest ab 2019 mit 54 Einstellungen (Workflow «Rückwärtstest», `cmc_test=1`, `cmc_robust=1`): Jede BTC-Länge zwischen 40 und 150 Tagen war bei allen Coin-Längen 40/50/60 besser als ohne Ampel; mit 100 Tagen +60,6 % statt +48,9 % pro Jahr, Rückgang −40 % statt −48 %, 2022 −15 % statt −33 %. Die Länge wurde nach Ansicht der Daten gewählt, real ist ein kleinerer Vorteil zu erwarten.

**Ablauf:** Einmal täglich, kurz nach Tagesschluss (00:00 UTC), mit Marktorders zu 0,05 % Gebühr. Ein Coin wird nachgezogen, wenn sein Gewicht mehr als 5 Prozentpunkte vom Ziel abweicht.

**Kassenbuch:** Der Bot führt ein eigenes Kassenbuch und handelt nur damit. Andere Guthaben auf dem Konto rührt er nicht an. Jeden Lauf gleicht er das Kassenbuch mit dem Konto ab.

**Modi:**
- **Demo** (`papier`, Standard): nur simuliert. Die API wird nicht benutzt, auch wenn Schlüssel hinterlegt sind.
- **live:** echte Orders.
- **pausiert**

**Steuerung:** in der App (Abschnitt Automatik) oder per ntfy-Befehlskanal:
- `auto status`
- `auto start`: tauscht 1000 € in USDC und handelt live.
- `auto stopp`
- `auto verkaufen`: verkauft alle Bestände der Automatik in USDC und pausiert.
- `auto papier`

**Daten:** Stand in `analyse/auto.json`, Orders in `handel/auto-JJJJ-MM.csv`.

**Live schalten** (nur durch dich):
1. Bei Bitvavo unter Einstellungen → API einen Schlüssel anlegen. Rechte: **Anzeigen** und **Handeln**, **nicht Auszahlen**.
2. Im Repository unter Settings → Secrets and variables → Actions zwei Secrets anlegen: `BITVAVO_KEY` und `BITVAVO_SECRET`.
3. Mindestens 1000 € auf Bitvavo einzahlen.
4. In der App beim Umschalter Demo/Live auf «Live starten» tippen und zweimal bestätigen (oder `auto start` senden). Zurück: «Demo» (verkauft die Bestände der Automatik in USDC). Die Secrets gelten ab dem nächsten Durchgang des Bots (spätestens nach 6 Stunden; sofort, wenn man den Workflow neu startet).

## Rückwärtstest Top 5 / 50 Tage auf USD-Basis (`research/`)

- **Rangliste:** CoinMarketCap-Monatslisten (Marktkapitalisierung, erster Sonntag im Monat, 2018–2026), ohne Stablecoins. Die Daten stehen in `research/cmc_top_monatlich.csv`.
- **Kurse:** Binance (USDT), Lücken aus Bitfinex (USD) und Bitvavo (EUR × EZB).
- **Kosten:** 0,10 % je Trade.
- **Skript und Ergebnis:** `research/top5_backtest.mjs`, `research/ergebnis_top5_backtest.json`. Starten im Tab Actions mit dem Workflow «Rückwärtstest».

## Risikoprüfung der Automatik

Jede Order der Automatik geht vor der Ausführung durch eine unabhängige Prüfung (`pruefeOrder` in `auto-logik.mjs`, Grenzen im Objekt `RISK`). Eine blockierte Order wird nicht ausgeführt. Der Bot meldet den Grund per Push, die übrigen Orders laufen weiter.

- **Markt:** nur `<Coin>-USDC`. Gekauft werden nur Coins der heutigen Top 5, verkauft nur Coins aus dem Kassenbuch.
- **Kauf:** höchstens 25 % des Kassenbuchwerts. Verkäufe sind durch den Bestand begrenzt, damit ein Ausstieg nie blockiert wird.
- **Tageslimit:** höchstens 12 Orders pro Tag (UTC).
- **Spread:** höchstens 0,5 % (Brief/Geld − 1).
- **Kurs:** Ein Kauf wird blockiert, wenn der Kurs mehr als 10 % vom letzten Tagesschluss abweicht. Ein Verkauf wird trotzdem ausgeführt, mit Warnung.
- **Menge:** Verkauft wird nie mehr, als im Kassenbuch und auf dem Konto liegt.
- **Reserve:** Die 5 % Reserve in USDC werden nie unterschritten.
- **Kontoabgleich:** Stimmen Kassenbuch und Konto nicht überein, gibt es keine Käufe, bis es wieder stimmt. Verkäufe gehen weiter.
- **Notausstieg** («auto verkaufen»): Geprüft werden nur Markt und Menge. Spread, Tageslimit und Kursabweichung erzeugen nur eine Warnung.

**CoinGecko-Ausfall:** Die letzte gültige Top-5-Liste wird gespeichert. Ist sie höchstens 3 Tage alt, verwendet der Bot sie. Sonst handelt er an diesem Tag nicht und versucht es bei späteren Läufen wieder. Er sortiert nie stillschweigend nach Umsatz.

**Plan:** Vor jeder Ausführung schreibt die Automatik den Plan des Tages nach `analyse/auto-plan.json`, mit jeder Order und dem Ergebnis der Prüfung. Die App zeigt ihn an. Mit «auto bestätigen ein» führt der Bot den Plan erst nach «auto ja» aus (gültig bis 23:59 UTC). Standard ist aus.

**Tests:** Die Tests liegen in `test/` und laufen mit `node --test test/*.test.mjs`. Der Workflow «Tests» führt sie bei jedem Push aus. Zusätzlich lässt der Bot sie bei jeder neuen Version vor dem Handel laufen. Schlagen sie fehl, handelt die Automatik nicht (Notausstieg geht weiterhin).

## Warnung bei Rückgang und Kalibrierung

- **Rückgangs-Warnung:** Liegt der Wert der Automatik 15 % oder mehr unter ihrem Höchststand, kommt ein Push. Danach folgt bei jedem weiteren 5er-Schritt (−20 %, −25 % …) wieder einer. Erholt sich der Wert über −10 %, beginnt die Zählung von vorn. Das ist bewusst nur eine Warnung und kein Stopp, denn die Strategie hatte im Rückwärtstest Rückgänge bis −50 %. Die App zeigt Höchststand und Abstand.
- **Kalibrierung des Kurzfrist-Modells** (`analyse/kalibrierung.json`, täglich): Der Bot nimmt die live geloggten Trefferwahrscheinlichkeiten, je Markt und Stunde, und vergleicht sie mit dem, was in den 48 Stunden danach passiert ist (Ziel vor Stop?).
  - **Brier-Score:** 0 ist perfekt.
  - **Skill:** Vergleich mit einer Vorhersage, die immer nur die Basisrate nennt. Über 0 heisst besser.
  - Dazu eine Tabelle «gesagt gegen eingetroffen» und die Bilanz der «Starker Kauf»-Signale.
  - Die App zeigt das im Abschnitt «Lernmodell».

## Absicherung für den Live-Betrieb

- **Zweite Quelle für die Marktkapitalisierung:** Ist CoinGecko nicht erreichbar, fragt der Bot CoinPaprika (gratis, ohne Schlüssel). Erst wenn beide ausfallen, nimmt er die gespeicherte Top-5-Liste (höchstens 3 Tage alt). Die App zeigt, woher die Rangliste stammt und wie alt sie ist.
- **Live-Start mit Bestätigung:** Bei «Live starten» ist der Bestätigungsmodus automatisch eingeschaltet. Der Bot schickt den Plan und kauft erst nach «auto ja». Ausschalten kannst du ihn in der App mit «Bestätigung aus», sobald die ersten echten Ausführungen stimmen.
- **Prüfung jeder echten Ausführung** (`pruefeAusfuehrung` in `auto-logik.mjs`): Order-Nummer vorhanden, ausgeführt, Kurs höchstens 3 % vom erwarteten, Gebühr höchstens 0,3 %, mindestens 90 % der Menge gefüllt. Bei einer Auffälligkeit wird das Kassenbuch trotzdem nachgeführt. Die Automatik pausiert und meldet sich per Push. Die letzten Prüfungen zeigt die App.
- **Datenschutz im Live-Betrieb:**
  - Automatik und Plan liegen verschlüsselt im Logbuch (`analyse/auto.enc`, `analyse/auto-plan.enc`). Öffentlich ist nur ein Hinweis.
  - Die Orders stehen in `handel/auto-JJJJ-MM.enc`.
  - In den öffentlichen Actions-Protokollen stehen keine Beträge.
  - Entschlüsselt wird nur in der App mit dem ntfy-Kanal, gleich wie beim Kontostand.
