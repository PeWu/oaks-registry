Generációs demográfiai és élettartam-jelentés a **[wikitree/wikitree-dynamic-tree](https://github.com/wikitree/wikitree-dynamic-tree)** projektből átvéve (`views/stats`, MIT licenc).

### Főbb jellemzők

- **Ősök és Leszármazottak mód:** Akár 10 generáció mutatóit is kiszámítja, opcionális **testvérek bevonásával** és **nem szerinti szűréssel**.
- **Részletes demográfiai oszlopok:** Profilok teljessége és ősvesztés, legkorábbi/legkésőbbi/átlagos születési év, átlagos házasságkötési kor, generációhossz, átlagos élettartam, valamint átlagos gyermek- és testvérszám.
- **Összesített kiemelések:** Legidősebb rokon (összesen, férfi, nő), teljes átlagos generációhossz és teljes átlagos élettartam.
- **Interaktív részletezés:** Kattintson bármelyik generációs sorra az adott generáció személyeinek megtekintéséhez és rendezéséhez; kattintson egy személyre a kijelöléshez vagy kiinduló személyként való beállításhoz.
- **Exportálás:** Önálló **SVG**, **PNG** és nyomtatható HTML jelentések.

A rokonszámok egy további egylépéses lekérdezést használnak akkor is, ha a testvérek el vannak rejtve. A hiányos átlagokat kötőjel helyettesíti. Az összesített élettartam a kerekítetlen időtartamokat minden egyes profilnál csak egyszer veszi figyelembe. Az életkor a születésnapokat számolja (nem szökőévekben február 29. helyett március 1.). A becsült dátumokat ~, a határokat < vagy > jelöli.
