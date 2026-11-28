# node-red-contrib-afya-week-calendar

[![npm](https://img.shields.io/npm/v/node-red-contrib-afya-week-calendar)](https://www.npmjs.com/package/node-red-contrib-afya-week-calendar)
[![license: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)

Node-RED weekly time switch. **Paint the ON times on a week calendar** – drag, move, copy and stretch blocks like in
Outlook – and the node sends `true` / `false` (or `1` / `0`) whenever the time of day in your time zone enters or
leaves them. Optional **random offset** of every switching time (presence simulation) and **active periods**
(from … to, also every year).

**[English](#english) · [Polski](#polski)**

---

## English

### Install

```bash
cd ~/.node-red
npm install node-red-contrib-afya-week-calendar
```

Requires Node-RED ≥ 3.0 and Node.js ≥ 18. The node appears in the **AFYA** palette group as **week calendar**.
An example flow is in *Import → Examples → node-red-contrib-afya-week-calendar*.

### Painting the week

| Gesture | What it does |
|---|---|
| **Drag** on the empty grid | paint an ON time – drag sideways to paint **several days** at once |
| **Click** on an empty place | dialog with exact times, more days and overnight times (`22:00 → 06:00`) |
| **Drag a block** | move it, also to another day · hold **Shift** = **copy** |
| **Top / bottom edge** of a block | stretch it · overlapping or touching blocks merge |
| **Click** a block | edit the times, copy it to other days, delete |
| **Ctrl / ⌘ + click** on a block | cut out one grid step (split it in two) |
| **×** on a block | delete it |
| **OFF** mode, or hold **Alt** | erase by dragging; a click deletes a block |
| **Day name** | copy / paste a day, copy it to Mon–Fri, Sat–Sun or every day, clear it |
| **Ctrl / ⌘ + Z**, **Ctrl / ⌘ + Shift + Z** | undo / redo |

The grid snaps to 5, 10, 15, 30 or 60 minutes; zoom with the magnifiers. While drawing, the time and length are shown
at the cursor. The red line is *now* in the node's time zone.

### Copying to other nodes

* **Export** – the week (and settings) as JSON, or as plain text, with a *Copy* button.
* **Import** – paste an export, pick **another week calendar node** from the list, or just type:

  ```text
  mon-fri 06:30-08:00, 16:00-22:30
  sat, sun 08:00-23:00
  weekend 22:00-02:00        # overnight – continues on the next day
  ```

  Day names in English or Polish (`pn, wt, śr …`), groups `daily`, `weekdays`, `weekend`.
* Copying the node itself (Ctrl+C / Ctrl+V) copies its week too.

### Settings

| Field | Description |
|---|---|
| **Time zone** | Empty = the time zone of the Node-RED server. **Docker usually runs in UTC** – the dialog warns you and offers your browser's zone (e.g. `Europe/Warsaw`). Summer/winter time is handled. |
| **Randomize ± minutes** | Every switching time moves by a random amount up to ± this – different every day, the same after a restart, different in every node. Times close to each other move less, so their order never changes and a short ON or OFF time never disappears. In the grid: hatched = random range, thin bar = the real times this week. |
| **Active** | *always*, or *only from … to …* – one or more periods, both dates inclusive, an empty date = open end, **every year** repeats it yearly (also across the new year, e.g. 1 Dec – 31 Mar). Outside the periods the node is OFF. |
| **Payload** | `true / false`, `1 / 0` or `"on" / "off"`. |
| **Topic** | Optional `msg.topic`. |
| **Send the state after deploy** | Sends the current state once after deploy / restart. |
| **Variable** | `global` or `flow` context variable with the state (readable from any flow). |

### Input

| `msg` | Effect |
|---|---|
| anything | answers with the current state (the message is passed on) |
| `payload = "on"` / `"off"` / `"toggle"` | manual ON / OFF until the schedule itself changes next time (like a thermostat) |
| `payload = "auto"` | back to the schedule |
| `payload = "disable"` / `"enable"`, or `msg.enable = false / true` | switch the node off (sends OFF) and on again – until redeploy |
| `msg.schedule` | new week until redeploy: the export (JSON or text), `{ mon: ["07:00-09:00"], … }` or 7 lists of `[startMinute, endMinute]` |

### Output

Sent on every change (checked at every full minute), after deploy (optional) and as an answer to every input message:

```json
{
  "payload": true,
  "topic": "lights",
  "calendar": {
    "state": true, "reason": "schedule", "scheduled": true, "enabled": true, "active": true,
    "next": { "state": false, "date": "2026-11-27", "time": "22:13", "label": "22:13", "inMinutes": 143 },
    "periodChange": null, "timezone": "Europe/Warsaw", "localTime": "2026-11-27 19:50", "randomize": 30
  }
}
```

`reason`: `schedule`, `override` (manual), `disabled` or `inactive` (outside the active periods).
The context variable holds the same object plus `value` and `timestamp`.

### Status

`ON · until 22:13` · `OFF · ON at Sat 06:47` · `ON (manual) · until …` · `disabled · OFF` · `inactive · from 2026-12-01`.

---

## Polski

Tygodniowy zegar sterujący do Node-RED. **Malujesz godziny włączenia na kalendarzu tygodnia** – przeciągasz,
przesuwasz, kopiujesz i rozciągasz bloki jak w Outlooku (i jak w grafiku kręgielni) – a węzeł wysyła `true` / `false`
(albo `1` / `0`) za każdym razem, gdy godzina w Twojej strefie czasowej wchodzi w zaznaczony czas lub z niego wychodzi.

### Instalacja

```bash
cd ~/.node-red
npm install node-red-contrib-afya-week-calendar
```

Wymaga Node-RED ≥ 3.0 i Node.js ≥ 18. Węzeł **week calendar** jest w grupie palety **AFYA**.

### Malowanie

* **przeciągnij** po pustej siatce – włączenie; w bok – kilka dni naraz,
* **klik** w puste miejsce – dokładne godziny, więcej dni, przez północ (`22:00 → 06:00`),
* **przeciągnij blok** – przesuń (też na inny dzień), z **Shift** – **kopiuj**,
* **górna / dolna krawędź** – rozciągnij, **klik w blok** – edycja, **×** – usuń,
* **Ctrl / ⌘ + klik** – wytnij jeden krok siatki (podział na dwa),
* tryb **OFF** albo **Alt** – gumka (przeciągnij), klik usuwa blok,
* **nazwa dnia** – kopiuj / wklej dzień, kopiuj na pn–pt, weekend, każdy dzień, wyczyść,
* **Ctrl / ⌘ + Z** – cofnij, **Ctrl / ⌘ + Shift + Z** – ponów.

### Kopiowanie do innych węzłów

**Export** (JSON z ustawieniami albo tekst, przycisk *Copy*) i **Import** (wklej, wybierz inny węzeł *week calendar*
z listy albo wpisz tekst, np. `pn-pt 06:30-08:00, 16:00-22:30`). Skopiowanie samego węzła (Ctrl+C / Ctrl+V) też
przenosi tydzień.

### Ustawienia

* **Time zone** – puste = strefa serwera Node-RED. **Docker zwykle działa w UTC** – okno to pokazuje i podpowiada
  strefę przeglądarki (np. `Europe/Warsaw`); czas letni/zimowy jest obsłużony.
* **Randomize ± minutes** – każda zmiana przesuwa się losowo o maks. ± tyle minut, codziennie inaczej (symulacja
  obecności), po restarcie tak samo, w każdym węźle inaczej. Bliskie zmiany przesuwają się mniej – kolejność się nie
  zmienia i krótki okres ON/OFF nie znika. Na siatce: kreskowanie = zakres losowania, cienki pasek = realne godziny
  w tym tygodniu.
* **Active** – *always* albo *only from … to …*: okresy od – do (włącznie, puste = bez końca), **every year** –
  co roku (także przez Nowy Rok, np. sezon grzewczy 1 XII – 31 III). Poza okresem węzeł jest wyłączony (OFF).
* **Payload** – `true / false`, `1 / 0` albo `"on" / "off"`; **Topic**; wysyłka stanu po deployu;
  **Variable** – zmienna `global` / `flow` ze stanem.

### Wejście

Dowolna wiadomość – aktualny stan; `on` / `off` / `toggle` – ręcznie do najbliższej zmiany w grafiku, `auto` – powrót
do grafiku; `enable` / `disable` (lub `msg.enable`); `msg.schedule` – nowy tydzień do redeployu.

### Wyjście

`msg.payload` = stan przy każdej zmianie (sprawdzane co pełną minutę) oraz `msg.calendar` ze szczegółami
(`reason`, `next`, `timezone`, …).

---

Marcin Chuć · [MIT](LICENSE)
