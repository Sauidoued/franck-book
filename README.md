<p align="center">
  <img src="public/logo.png" alt="Franck Book" width="380">
</p>

<h1 align="center">Franck Book</h1>

<p align="center"><strong>Collez le lien. Obtenez le PDF.</strong><br>
Franck Book photographie les pages affichées par le lecteur Scribd, puis les assemble dans un PDF haute définition prêt à télécharger.</p>

![Aperçu de l'interface de Franck Book](docs/apercu.png)

> **Un outil, pas un contournement.** Franck Book ne demande aucun compte Scribd, n'enlève aucun filigrane et ne déverrouille ni les aperçus ni les documents payants. Il capture uniquement les pages que le lecteur affiche réellement dans votre navigateur.

---

## Sommaire

- [Fonctionnalités](#fonctionnalités)
- [Comment ça marche](#comment-ça-marche)
- [Démarrage rapide (Windows)](#démarrage-rapide-windows)
- [Configuration](#configuration)
- [API HTTP locale](#api-http-locale)
- [Application Android](#application-android)
- [Limites et fonctionnement honnête](#limites-et-fonctionnement-honnête)
- [Structure du projet](#structure-du-projet)
- [Tests](#tests)
- [Identifiants techniques](#identifiants-techniques)

---

## Fonctionnalités

- **Un lien, un PDF** : collez l'adresse d'un document Scribd (`fr.scribd.com/document/…`, `/doc/…`, `/presentation/…`, `/read/…`, `/embeds/…`) et la capture démarre automatiquement.
- **Interface en français** : suivi en direct de la page en cours, aperçu de la dernière page capturée, temps écoulé, annulation possible.
- **PDF fidèle** : une image pleine page par page, au format d'origine du document (par exemple 432 × 648 pt pour un 6 × 9 pouces), avec titre et auteur dans les métadonnées.
- **Honnête en cas de blocage** : si Scribd remplace une page par une demande de déverrouillage, la capture s'arrête et propose un **PDF partiel** clairement identifié (par exemple « PDF partiel : pages 1 à 7 sur 77 »).
- **Historique local** : les captures récentes restent disponibles 2 heures, avec aperçu et téléchargement.
- **Application Android** : le téléphone sert d'écran et de télécommande ; le moteur de capture tourne sur le PC (USB via `adb reverse` ou Wi-Fi).
- **Sans installation lourde** : le serveur utilise Node.js et le Chrome ou Edge déjà installé sur la machine.

## Comment ça marche

1. **Validation du lien** : seuls les domaines `*.scribd.com` et les chemins de documents sont acceptés. Le serveur ne peut pas être détourné pour ouvrir un autre site.
2. **Ouverture dans Chrome ou Edge headless** : Playwright pilote le navigateur en arrière-plan (aucune fenêtre visible), avec un profil propre et sans compte Scribd.
3. **Capture page par page** : pour chaque page, Franck Book fait défiler `#outer_page_N` au centre de l'écran, attend le rendu des polices et des images, clone la page affichée dans une scène isolée (les menus et publicités du lecteur disparaissent) puis prend une capture JPEG haute définition (facteur d'échelle 2).
4. **Assemblage** : `pdf-lib` réunit les captures en un PDF aux dimensions d'origine, avec titre, auteur, sujet et langue.
5. **Téléchargement** : le PDF est proposé dans le navigateur ou enregistré sur le téléphone dans `Téléchargements/Franck Book/`.

Les captures sont stockées localement dans `data/jobs/` et purgées automatiquement au bout de 2 heures.

## Démarrage rapide (Windows)

**Prérequis**

- Windows 10 ou 11 ;
- [Node.js](https://nodejs.org) 20 ou plus ;
- Google Chrome ou Microsoft Edge installé.

**Lancement**

Double-cliquez sur **`demarrer.cmd`** à la racine du projet. Le script installe les dépendances au premier lancement, démarre le serveur et ouvre l'application dans votre navigateur (`http://localhost:3000`). Laissez la fenêtre noire ouverte pendant la capture ; `Ctrl+C` arrête le serveur.

**En ligne de commande**

```powershell
npm install
npm start
```

Puis ouvrez <http://localhost:3000>. Pour lancer sans ouvrir de navigateur : `set SCRIBCAPTURE_NO_OPEN=1` avant `npm start`.

**Premier essai**

1. Copiez l'adresse d'un document Scribd, par exemple `https://fr.scribd.com/document/169090248/Sanford-Journal-of-Public-Policy-Volume-3-No-1`.
2. Collez-la dans le champ « Lien du document Scribd » puis cliquez sur **Capturer en PDF** (ou sur **Coller** pour utiliser le presse-papiers).
3. Suivez la progression. Si le document est complet, le bouton **Télécharger le PDF** apparaît. S'il est restreint en cours de route, Franck Book affiche « PDF partiel » avec le nombre de pages réellement obtenues.

## Configuration

Toutes les options sont des variables d'environnement, à définir avant `npm start` (par exemple `set HOST=0.0.0.0` dans l'invite de commandes).

| Variable | Défaut | Rôle |
| --- | --- | --- |
| `PORT` | `3000` | Port d'écoute. Si le port est occupé, les ports suivants (jusqu'à +9) sont essayés automatiquement. |
| `HOST` | `127.0.0.1` | Interface d'écoute. Passez à `0.0.0.0` pour autoriser un téléphone en Wi-Fi. |
| `SCRIBCAPTURE_MAX_PAGES` | `500` | Nombre maximal de pages capturées par document. |
| `SCRIBCAPTURE_DATA_DIR` | `data/jobs` | Dossier de travail des captures et des PDF. |
| `SCRIBCAPTURE_BROWSER_PATH` | détection automatique | Chemin explicite vers `chrome.exe` ou `msedge.exe`. |
| `SCRIBCAPTURE_NO_OPEN` | non défini | Mettez `1` pour ne pas ouvrir le navigateur au démarrage. |
| `SCRIBCAPTURE_DEBUG` | non défini | Mettez `1` pour journaliser les requêtes et les étapes de capture (diagnostic). |

## API HTTP locale

Le serveur expose une petite API JSON utilisée par l'interface web et l'application Android.

| Méthode | Route | Description |
| --- | --- | --- |
| `GET` | `/api/info` | Nom, version, navigateur détecté et limite de pages. |
| `GET` | `/api/jobs` | Liste des captures (plus récentes en premier). |
| `POST` | `/api/jobs` | Crée une capture. Corps : `{ "url": "https://fr.scribd.com/document/…" }`. Réponse `201`. |
| `GET` | `/api/jobs/:id` | État détaillé d'une capture (progression, page en cours, résultat, erreur). |
| `DELETE` | `/api/jobs/:id` | Annule une capture en attente ou en cours. |
| `GET` | `/api/jobs/:id/pages/:page` | Aperçu JPEG d'une page déjà capturée. |
| `GET` | `/api/jobs/:id/pdf` | Télécharge le PDF terminé (complet ou partiel). |

**Statuts d'une capture** : `queued`, `starting`, `capturing`, `assembling`, `done`, `error`, `cancelled`. Une seule capture tourne à la fois ; les suivantes attendent dans la file.

**Codes d'erreur principaux** : `INVALID_URL`, `UNSUPPORTED_HOST`, `UNSUPPORTED_URL`, `DOCUMENT_RESTRICTED`, `DOCUMENT_NOT_FOUND`, `VIEWER_UNAVAILABLE`, `NAVIGATION_FAILED`, `PAGE_UNAVAILABLE`, `TOO_MANY_PAGES`, `BROWSER_NOT_FOUND`, `JOB_NOT_FOUND`, `PDF_NOT_READY`, `PDF_EXPIRED`.

L'interface est servie avec une politique de sécurité stricte (CSP `default-src 'self'`, aucun script ni style externe) ; les polices Newsreader et Manrope sont auto-hébergées dans `public/fonts/`.

## Application Android

Le dossier `android/` contient une application native (Java + AppCompat) qui affiche l'interface servie par le PC dans une WebView. Le téléphone n'effectue aucune capture lui-même : il pilote le serveur Franck Book lancé sur l'ordinateur.

**Prérequis de compilation**

- JDK 17 ou plus (testé avec JDK 21) ;
- Android SDK avec la plateforme 36 et les build-tools (créez `android/local.properties` avec `sdk.dir=…` ou définissez `ANDROID_HOME`).

**Compiler**

```powershell
cd android
.\gradlew.bat assembleDebug     # APK de test : app\build\outputs\apk\debug\app-debug.apk
.\gradlew.bat assembleRelease   # APK finale : app\build\outputs\apk\release\app-release.apk
```

Pour signer l'APK release, créez `android/keystore.properties` (fichier ignoré par Git) :

```properties
storeFile=keystore/franck-book-release.jks
storePassword=votre_mot_de_passe
keyAlias=franck-book
keyPassword=votre_mot_de_passe
```

Sans ce fichier, l'APK release est produite non signée. Le keystore et ses mots de passe ne doivent jamais être commités.

**Installer et connecter**

```powershell
adb install -r -g android\app\build\outputs\apk\release\app-release.apk
adb reverse tcp:3000 tcp:3000
```

1. Sur le téléphone, ouvrez **Franck Book**. Sur certains constructeurs (Xiaomi/HyperOS, par exemple), une confirmation d'installation peut être demandée sur le téléphone.
2. En USB, la commande `adb reverse` ci-dessus relie le port 3000 du téléphone à celui du PC : l'application utilise par défaut `http://127.0.0.1:3000`.
3. En Wi-Fi, démarrez le serveur avec `HOST=0.0.0.0`, puis saisissez dans l'écran « Serveur local introuvable » l'adresse locale du PC, par exemple `http://192.168.1.20:3000` (autorisez Node.js dans le pare-feu Windows si nécessaire).

**Comportement de l'application**

- Écran de chargement à l'effigie de Franck Book, puis interface web plein écran.
- Bouton **Coller** : le presse-papiers est lu côté Android puis transmis à l'interface (pont `ScribCaptureNative`).
- Téléchargement des PDF via `DownloadManager` vers `Téléchargements/Franck Book/<titre>-<id>.pdf`, avec notification et proposition d'ouverture dans la visionneuse PDF.
- Écran d'erreur natif si le serveur est injoignable, avec détail de l'erreur, champ « Adresse du serveur » et bouton **Réessayer**.
- La rotation de l'écran ne recharge pas la page ; le bouton Retour navigue dans l'historique de la WebView.

## Limites et fonctionnement honnête

- **Aucun contournement** : Franck Book n'utilise pas de compte Scribd, ne retire pas les filigranes, ne débloque pas les aperçus et n'essaie pas de déjouer les protections du lecteur.
- **Documents restreints** : lorsqu'un document exige un abonnement ou un import avant la première page, la capture s'arrête avec le message « Document restreint par Scribd ». Si la demande de déverrouillage apparaît en cours de capture, Franck Book s'arrête à cette page et propose un **PDF partiel** (pages 1 à N sur M), dont le titre et le sujet mentionnent explicitement « PDF partiel ». Scribd peut aussi afficher cet écran de façon variable selon les documents, les périodes ou le nombre de requêtes : c'est un comportement du service, assumé et non contourné.
- **Ce que le lecteur n'affiche pas n'est pas capturé** : les pages masquées par un aperçu limité restent inaccessibles.
- **Qualité** : les pages sont des photographies du rendu Scribd (JPEG haute définition), pas le texte d'origine ; le PDF n'est donc pas interrogeable ni modifiable.
- **Ressources** : une capture à la fois, 500 pages maximum par défaut, rétention de 2 heures, PDF partiel d'un document long potentiellement volumineux.
- **Dépendance à Scribd** : le fonctionnement repose sur la structure actuelle du lecteur ; un changement de Scribd ou une vérification anti-robot peut empêcher la capture (le journal `SCRIBCAPTURE_DEBUG=1` aide alors au diagnostic).
- **Droits d'auteur** : utilisez Franck Book uniquement pour des documents que vous avez le droit de conserver ou d'imprimer. L'outil est un confort de numérisation, pas un moyen de diffusion d'œuvres protégées.

## Structure du projet

```text
.
├── demarrer.cmd              Lanceur Windows (vérifie Node, installe si besoin, démarre)
├── server.js                 Serveur Express : API, fichiers statiques, CSP, démarrage
├── package.json              Dépendances : express, playwright-core, pdf-lib
├── logo.png                  Logo source (1024 × 1024)
├── src/
│   ├── browser.js            Détection et lancement de Chrome / Edge headless
│   ├── capture.js            Boucle de capture, détection des restrictions, PDF partiel
│   ├── jobs.js               File d'attente, statuts, progression, purge après 2 h
│   ├── pdf.js                Assemblage des captures JPEG en PDF (pdf-lib)
│   ├── url.js                Validation et normalisation des liens Scribd
│   └── errors.js             Erreurs applicatives (code, message, statut HTTP)
├── public/                   Interface web (HTML, CSS, JS, polices, logo)
├── tests/
│   └── smoke.test.js         Tests de fumée (node:test), sans réseau ni navigateur
├── docs/                     Captures d'écran pour la documentation
├── android/                  Application Android (Gradle, Java, ressources)
│   ├── app/src/main/java/com/scribcapture/app/MainActivity.java
│   ├── app/src/main/res/     Icônes, layout, textes, thème
│   └── app/build.gradle      Configuration Android (minSdk 29, targetSdk 36)
└── data/                     Captures et PDF temporaires (ignoré par Git)
```

## Tests

```powershell
npm test
```

Les tests de fumée vérifient sans réseau ni navigateur : la validation des liens Scribd (cas valides, texte collé, domaines et chemins refusés), les noms de fichiers et l'en-tête `Content-Disposition`, le calcul des dimensions de page, l'assemblage d'un PDF à partir de plusieurs JPEG, puis l'API HTTP (information, page d'accueil et CSP, liste vide, requêtes invalides, captures inconnues).

## Identifiants techniques

Le nom visible est **Franck Book** partout (interface, application Android, PDF, notifications). Certains identifiants conservent l'ancien nom `ScribCapture` pour rester compatibles avec les installations et les scripts existants :

- le nom de package Android `com.scribcapture.app` ;
- les variables d'environnement `SCRIBCAPTURE_*` et le dossier de données `data/jobs` ;
- le pont JavaScript `ScribCaptureNative` / `__scribcaptureReceiveClipboard` et les préférences Android `scribcapture` ;
- les messages de journal `[ScribCapture]`.
