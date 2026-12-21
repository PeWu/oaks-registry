# Wykres linii życia

Chronologiczny wykres genealogiczny inspirowany dodatkiem **LifeLineChartView** z programu Gramps oraz biblioteką `life_line_chart`. Każda osoba jest przedstawiona jako linia życia umieszczona na wspólnej osi lat, dzięki czemu od razu widać nakładanie się pokoleń, długość życia, małżeństwa oraz gałęzie rodziny.

## Funkcje

- **Tryb przodków i potomków:** Przełączaj między wykresem przodków a wykresem potomków wybranej osoby głównej.
- **Prawdziwa oś czasu:** Linie życia są dokładnie wyrównane do lat kalendarzowych z automatyczną siatką i etykietami.
- **Szacowanie brakujących dat:** Brakujące daty urodzenia, ślubu i śmierci są szacowane na podstawie danych rodziny (ślubu rodziców, urodzin dzieci lub typowej długości życia) i oznaczane przerywanym zakończeniem.
- **5 schematów kolorów:** Kolorowanie unikalne dla osoby, według nazwiska, pokolenia, gałęzi rodziny lub płci.
- **Elastyczny układ:** Orientacja pionowa (klasyczny układ Gramps) lub pozioma, odwracanie osi czasu oraz kompaktowe upakowanie ścieżek.
- **Interaktywna nawigacja:** Pojedyncze kliknięcie zaznacza osobę; podwójne kliknięcie, klawisz `Enter` lub przycisk **Ustaw jako osobę główną** zmienia osobę główną wykresu.
- **Eksport:** Zapis do SVG, PNG, PDF oraz wersji do druku (HTML).
