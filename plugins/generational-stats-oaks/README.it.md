Report demografico e sulla longevità per generazione portato da **[wikitree/wikitree-dynamic-tree](https://github.com/wikitree/wikitree-dynamic-tree)** (`views/stats`, licenza MIT).

### Funzionalità principali

- **Modalità Antenati e Discendenti:** Calcola le metriche fino a 10 generazioni, con opzioni per **includere fratelli e sorelle** e filtrare per **sesso**.
- **Colonne demografiche ricche:** Completezza dei profili e implesso, anno di nascita più antico/recente/medio, età media al matrimonio, durata della generazione, durata media della vita, media di figli e media di fratelli e sorelle.
- **Riepilogo generale:** Parente più longevo (complessivo, uomo, donna), durata media complessiva della generazione e durata media complessiva della vita.
- **Dettaglio interattivo:** Fai clic su qualsiasi riga di generazione per esaminare e ordinare le persone di quella generazione; fai clic su una persona per selezionarla o impostarla come radice.
- **Esportazioni:** Report autonomi in **SVG**, **PNG** e HTML stampabile.

I conteggi dei parenti utilizzano una query aggiuntiva di un passo anche quando i fratelli sono nascosti. Un trattino sostituisce le medie incomplete. La longevità complessiva aggrega le durate non arrotondate una sola volta per profilo distinto. Le età contano i compleanni (1° marzo per il 29 febbraio negli anni non bisestili). Le date stimate usano ~, i limiti usano < o >.
