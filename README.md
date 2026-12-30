<p align="center">
  <img src="public/logo.png" alt="Franck Book" width="380">
</p>

<h1 align="center">Franck Book</h1>

<p align="center"><strong>Collez le lien. Obtenez le PDF.</strong><br>
Franck Book photographie les pages affichées par le lecteur Scribd, puis les assemble dans un PDF haute définition prêt à télécharger.</p>

![Aperçu de l'interface de Franck Book](docs/apercu.png)

> **Un outil, pas un contournement.** Franck Book ne demande aucun compte Scribd, n'enlève aucun filigrane et ne déverrouille ni les aperçus ni les documents payants. Il capture uniquement les pages que le lecteur affiche réellement dans votre navigateur.

> **Déploiements disponibles** : le service Render <https://franck-book.onrender.com> (captures possibles) et le déploiement Vercel <https://franck-book.vercel.app> (mode serverless, PDF assemblé dans le navigateur). Attention : depuis l'IP des fonctions Vercel, Scribd peut afficher un page de vérification (CAPTCHA « Client Challenge ») avant l'ouverture du lecteur ; les captures de documents réels échouent alors avec `VIEWER_UNAVAILABLE` — utilisez l'URL Render pour capturer réellement un document Scribd.

---

## Sommaire

- [Fonctionnalités](#fonctionnalités)
- [Comment ça marche](#comment-ça-marche)
- [Démarrage rapide (Windows)](#démarrage-rapide-windows)
- [Configuration](#configuration)
- [Déploiement web (Render / Docker)](#déploiement-web-render--docker)
- [Déploiement Vercel (serverless)](#déploiement-vercel-serverless)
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
- **Application Android** : le téléphone sert d'écran et de télécommande ; le moteur de capture tourne sur le serveur hébergé (Render, Docker, VPS…), sur Vercel (mode serverless par lots) ou sur le PC (Wi-Fi avec détection automatique, ou USB via `adb reverse`).
- **Sans installation lourde** : le serveur utilise Node.js et le Chrome ou Edge déjà installé sur la machine ; sur Vercel, Chromium est fourni par `@sparticuz/chromium` et le PDF est assemblé dans le navigateur.

## Comment ça marche

1. **Validation du lien** : seuls les domaines `*.scribd.com` et les chemins de documents sont acceptés. Le serveur ne peut pas être détourné pour ouvrir un autre site.
2. **Ouverture dans Chrome ou Edge headless** : Playwright pilote le navigateur en arrière-plan (aucune fenêtre visible), avec un profil propre et sans compte Scribd.
3. **Capture page par page** : pour chaque page, Franck Book fait défiler `#outer_page_N` au centre de l'écran, attend le rendu des polices et des images, clone la page affichée dans une scène isolée (les menus et publicités du lecteur disparaissent) puis prend une capture JPEG haute définition (facteur d'échelle 2 ; échelle 1 en mode mémoire limitée et sur Vercel).
4. **Assemblage** : `pdf-lib` réunit les captures en un PDF aux dimensions d'origine, avec titre, auteur, sujet et langue.
5. **Téléchargement** : le PDF est proposé dans le navigateur ou enregistré sur le téléphone dans `Téléchargements/Franck Book/`.

Les captures sont stockées localement dans `data/jobs/` et purgées automatiquement au bout de 2 heures.

**Sur Vercel**, le même moteur fonctionne sans disque partagé ni processus persistant : chaque appel à `POST /api/capture` lance Chromium, capture un **lot** de pages et les renvoie en flux NDJSON (métadonnées, progression, pages JPEG en base64). L'interface (`public/vercel-app.js`) enchaîne les lots tant qu'il reste des pages, garde les images dans le navigateur, puis assemble le PDF avec `pdf-lib` côté client et propose le téléchargement. Le serveur reste sans état : rien n'est conservé entre deux lots.

## Démarrage rapide (Windows)

**Prérequis**

- Windows 10 ou 11 ;
- [Node.js](https://nodejs.org) 20 ou plus ;
- Google Chrome ou Microsoft Edge installé.

**Lancement**

Double-cliquez sur **`demarrer.cmd`** à la racine du projet. Le script installe les dépendances au premier lancement, démarre le serveur et ouvre l'application dans votre navigateur (`http://localhost:3000`). Laissez la fenêtre noire ouverte pendant la capture ; `Ctrl+C` arrête le serveur.

Le serveur écoute par défaut sur le réseau local (`0.0.0.0`) : la console affiche l'adresse Wi-Fi à ouvrir depuis un téléphone (`http://192.168.x.x:3000`) ainsi que le lien de l'APK Android (`/app/franck-book.apk`). Pour limiter le serveur à cet ordinateur, définissez `HOST=127.0.0.1`.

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
| `HOST` | `0.0.0.0` | Interface d'écoute. `0.0.0.0` autorise le téléphone sur le même Wi-Fi ; `127.0.0.1` limite l'accès à cet ordinateur. |
| `SCRIBCAPTURE_DISCOVERY` | activé | Mettez `0` pour désactiver la réponse UDP (port 41234) qui permet à l'application Android de trouver le serveur sur le Wi-Fi. |
| `SCRIBCAPTURE_MAX_PAGES` | `500` | Nombre maximal de pages capturées par document. |
| `SCRIBCAPTURE_DATA_DIR` | `data/jobs` | Dossier de travail des captures et des PDF. |
| `SCRIBCAPTURE_BROWSER_PATH` | détection automatique | Chemin explicite vers Chrome, Edge ou Chromium (utile en Docker/Linux). |
| `SCRIBCAPTURE_NO_OPEN` | non défini | Mettez `1` pour ne pas ouvrir le navigateur au démarrage. |
| `SCRIBCAPTURE_DEBUG` | non défini | Mettez `1` pour journaliser les requêtes et les étapes de capture (diagnostic). |
| `SCRIBCAPTURE_LOW_MEMORY` | activé sur Render | `1` réduit l'empreinte de Chromium (processus unique, publicités et traqueurs tiers bloqués, viewport 512 × 384, échelle 1, JPEG 85) pour tenir dans 512 Mo de RAM. Automatique quand `RENDER=true` ; `0` force le mode normal. |
| `SCRIBCAPTURE_SINGLE_PROCESS` | `1` en mode mémoire limitée | `0` désactive `--single-process` (diagnostic) tout en gardant les autres réglages mémoire. |
| `SCRIBCAPTURE_VIEWPORT_WIDTH` / `SCRIBCAPTURE_VIEWPORT_HEIGHT` | `1440` / `1000` (`512` / `384` en mode mémoire limitée, `1024` / `768` sur Vercel) | Dimensions logiques de la fenêtre de capture. En mode mémoire limitée, ces valeurs sont plafonnées à 512 × 384 ; sur Vercel, à 1024 × 768. |
| `SCRIBCAPTURE_SCALE` | `2` (`1` en mode mémoire limitée ou sur Vercel) | Facteur d'échelle (deviceScaleFactor) des captures ; plafonné à 1 en mode mémoire limitée et sur Vercel. |
| `SCRIBCAPTURE_JPEG_QUALITY` | `90` (`85` en mode mémoire limitée, `82` sur Vercel) | Qualité JPEG des captures (40 à 100). |
| `SCRIBCAPTURE_BATCH_PAGES` | `45` (Vercel) | Nombre maximal de pages capturées par lot serverless. |
| `SCRIBCAPTURE_BATCH_BYTES` | `3145728` (Vercel) | Taille maximale (base64 cumulé) des pages renvoyées dans un lot, pour rester sous la limite de réponse de Vercel. |
| `SCRIBCAPTURE_BATCH_NO_PAGE_MS` / `SCRIBCAPTURE_BATCH_HARD_MS` | `205000` / `250000` (Vercel) | Budgets de temps d'un lot : arrêt des nouvelles pages, puis fermeture forcée du navigateur, pour terminer avant la limite de 300 s d'une fonction Vercel. |

## Déploiement web (Render / Docker)

GitHub héberge le **code** du projet, pas un serveur Node.js en fonctionnement : pour que l'application Android se connecte à un serveur web public sans passer par le PC, il faut déployer le serveur chez un hébergeur. Le dépôt est prêt pour **Render** (offre gratuite, connexion avec GitHub) grâce au fichier [`render.yaml`](render.yaml) et au [`Dockerfile`](Dockerfile) (Chromium et ses dépendances inclus).

**Déployer sur Render**

1. Ouvrez <https://render.com/deploy?repo=https://github.com/Sauidoued/franck-book> et connectez-vous avec GitHub.
2. Autorisez Render à lire le dépôt `Sauidoued/franck-book`, puis cliquez sur **Apply** : Render construit l'image Docker et démarre le service `franck-book`.
3. Une fois le déploiement vert, l'application est disponible en HTTPS à l'adresse indiquée par Render (par exemple `https://franck-book.onrender.com`). Vérifiez avec `https://franck-book.onrender.com/api/info`.

> Le service est déjà en ligne à l'adresse **<https://franck-book.onrender.com>** : chaque poussée sur la branche `main` redéploie automatiquement le service. L'offre gratuite de Render met le service en veille après 15 minutes sans requête : la première ouverture (ou la première capture) prend alors environ une minute. La mémoire est limitée à 512 Mo ; Franck Book y active donc automatiquement le mode mémoire limitée (`RENDER=true` → `SCRIBCAPTURE_LOW_MEMORY`), et `render.yaml` fixe les mêmes réglages. Pour un usage intensif ou une qualité maximale, passez sur une offre supérieure (`SCRIBCAPTURE_LOW_MEMORY=0`).

**Avec Docker (VPS, NAS, Cloud Run…)**

```powershell
docker build -t franck-book .
docker run -d --name franck-book -p 3000:3000 --memory 1g franck-book
```

Le conteneur écoute sur `0.0.0.0` et lit la variable `PORT` fournie par l'hébergeur. Pour Google Cloud Run :

```bash
gcloud builds submit --tag gcr.io/MON_PROJET/franck-book
gcloud run deploy franck-book --image gcr.io/MON_PROJET/franck-book --memory 1Gi --timeout 3600 --port 3000 --allow-unauthenticated
```

**Sécurité** : une instance publique est accessible à toute personne qui possède l'adresse (captures, historique et PDF compris). Réservez-la à votre usage personnel ou ajoutez un mot de passe devant le service (Cloud Run IAM, proxy, etc.). Les captures restent sur le disque éphémère du conteneur et sont supprimées au bout de 2 heures. Scribd peut aussi réserver un accueil différent (captcha, page de déverrouillage) aux adresses d'hébergeurs.

**Application Android** : par défaut, l'application se connecte au déploiement Vercel <https://franck-book.vercel.app> (mode serverless), sans PC ni câble USB (les anciennes versions enregistraient une adresse locale : la version 1.2 bascule une fois pour toutes sur un serveur hébergé ; la version 1.3.1 bascule sur le déploiement Vercel). Si le déploiement Vercel est injoignable, elle cherche automatiquement un serveur Franck Book sur le Wi-Fi local avant d'afficher l'écran d'erreur, où l'adresse du serveur reste modifiable.

## Déploiement Vercel (serverless)

Le serveur Express classique (Render/Docker/local) ne peut pas tourner tel quel sur Vercel : les fonctions sont sans état, sans disque partagé et limitées à 300 s et 2 Go / 1 vCPU sur l'offre Hobby. Franck Book dispose donc d'une **adaptation Vercel** dédiée, sans rien changer au fonctionnement local/Render :

- `api/info.js` : `GET /api/info` (nom, version, `runtime: "vercel"`, `batch: true`).
- `api/capture.js` : `POST /api/capture` avec `{ "url": "…", "startPage": 1 }`. La réponse est un flux **NDJSON** : lignes `status`, `meta`, `progress`, `page` (JPEG en base64), `batch_end` ou `error`. Un appel capture un lot de pages puis s'arrête proprement ; l'interface relance l'appel suivant avec `startPage = nextPage`.
- `src/serverless-capture.js` : logique de capture d'un lot (mêmes réglages du lecteur, mêmes règles honnêtes ; si Scribd demande un déverrouillage en cours de document, `batch_end.partial` et `restriction` décrivent le PDF partiel).
- `src/browser.js` : en serverless (`VERCEL=1`), lance `@sparticuz/chromium` (Chromium Linux décompressé dans `/tmp`) avec `playwright-core`.
- `public/vercel.html` + `public/vercel-app.js` : interface dédiée ; `pdf-lib` est chargé dans le navigateur (`/vendor/pdf-lib.min.js`) pour assembler le PDF (dimensions d'origine, par exemple 432 × 648 pt, mêmes métadonnées) et proposer le téléchargement.
- `scripts/build-vercel.js` + `vercel.json` : le build prépare `dist-vercel/` (interface, styles, polices, logo, `pdf-lib`) ; `api/capture.js` inclut `node_modules/@sparticuz/chromium/bin/**` et a `maxDuration: 300`. La route `/app/franck-book.apk` redirige vers la dernière release GitHub.

**Déployer**

```powershell
npx vercel login          # une seule fois : connexion au compte Vercel
npx vercel --prod         # depuis la racine du projet
```

Répondez aux questions du CLI (créer un nouveau projet, accepter le nom proposé), puis vérifiez `https://<projet>.vercel.app/api/info` et une capture réelle.

**Bon à savoir**

- **Qualité** : sur Vercel, les pages sont capturées en 1024 × 768, échelle 1, JPEG 82 (compromis mémoire/temps pour 1 vCPU et 2 Go), assemblé en PDF au format du document.
- **Documents longs** : chaque lot relance Chromium (environ 20 à 35 s d'ouverture du lecteur Scribd) ; un document de plusieurs dizaines de pages demande plusieurs lots successifs. Les pages restent dans la mémoire du navigateur jusqu'à l'assemblage du PDF.
- **Limites Vercel Hobby** : 300 s maximum par fonction, 2 Go de RAM / 1 vCPU, réponse streamée. Franck Book arrête un lot au plus tard à 250 s (plus aucune nouvelle page après 205 s) et plafonne chaque lot à 45 pages ou 3 Mo de base64. Les quotas Hobby (heures de CPU actif, invocations, mémoire provisionnée) s'appliquent à l'usage.
- **Fonctionnement honnête** : mêmes règles que Render — aucune page masquée n'est capturée, un verrouillage Scribd donne un PDF partiel signalé ou une erreur `DOCUMENT_RESTRICTED`. Attention : depuis l'IP des fonctions Vercel, Scribd peut afficher une page de vérification (CAPTCHA « Client Challenge ») avant l'ouverture du lecteur ; la capture échoue alors avec l'erreur `VIEWER_UNAVAILABLE` (le titre et le texte de la page sont journalisés). Franck Book ne résout pas ce CAPTCHA et ne contourne pas cette restriction : dans ce cas, l'interface affiche le bouton **Continuer sur le serveur Render**, qui transmet le même lien à <https://franck-book.onrender.com/?url=…> pour une capture automatique (l'interface Render/local lit le paramètre `?url=` et démarre la capture ; le service gratuit peut mettre jusqu'à une minute à se réveiller). L'hébergement persistant (Render) a un meilleur trafic et permet généralement les captures.
- **Sans état** : pas d'historique côté serveur ; fermer ou recharger l'onglet perd la capture en cours.
- **Application Android 1.3.1** : le pont natif `savePdfBase64` enregistre dans `Téléchargements/Franck Book/` le PDF assemblé par le navigateur (Vercel), via `MediaStore`, puis propose de l'ouvrir. L'adresse du serveur reste modifiable dans l'écran d'erreur de l'application.

## API HTTP locale

Le serveur expose une petite API JSON utilisée par l'interface web et l'application Android.

| Méthode | Route | Description |
| --- | --- | --- |
| `GET` | `/api/info` | Nom, version, navigateur détecté, limite de pages et adresses réseau locales (`lan`). |
| `GET` | `/app/franck-book.apk` | Télécharge l'APK Android 1.3.1. En local, sert l'APK release compilé dans `android/app/build/outputs/apk/release/` ; sur l'instance hébergée (sans dossier `android/`), redirige vers l'APK joint à la dernière release GitHub (`releases/latest/download/franck-book.apk`). |
| `GET` | `/api/jobs` | Liste des captures (plus récentes en premier). |
| `POST` | `/api/jobs` | Crée une capture. Corps : `{ "url": "https://fr.scribd.com/document/…" }`. Réponse `201`. |
| `GET` | `/api/jobs/:id` | État détaillé d'une capture (progression, page en cours, résultat, erreur). |
| `DELETE` | `/api/jobs/:id` | Annule une capture en attente ou en cours. |
| `GET` | `/api/jobs/:id/pages/:page` | Aperçu JPEG d'une page déjà capturée. |
| `GET` | `/api/jobs/:id/pdf` | Télécharge le PDF terminé (complet ou partiel). |

**Statuts d'une capture** : `queued`, `starting`, `capturing`, `assembling`, `done`, `error`, `cancelled`. Une seule capture tourne à la fois ; les suivantes attendent dans la file.

**Mode Vercel** : seules `GET /api/info` et `POST /api/capture` existent (pas de file d'attente ni d'historique serveur). `POST /api/capture` répond en NDJSON streamé avec les événements `status`, `meta`, `progress`, `page` (champ `data` : JPEG base64), `batch_end` (`nextPage`, `done`, `partial`, `restriction`) ou `error` (`code`, `message`). Les erreurs de validation (`INVALID_URL`, `INVALID_PAGE`, `INVALID_JSON`, `METHOD_NOT_ALLOWED`) sont renvoyées en JSON classique.

**Codes d'erreur principaux** : `INVALID_URL`, `UNSUPPORTED_HOST`, `UNSUPPORTED_URL`, `DOCUMENT_RESTRICTED`, `DOCUMENT_NOT_FOUND`, `VIEWER_UNAVAILABLE`, `NAVIGATION_FAILED`, `PAGE_UNAVAILABLE`, `TOO_MANY_PAGES`, `BROWSER_NOT_FOUND`, `JOB_NOT_FOUND`, `PDF_NOT_READY`, `PDF_EXPIRED`.

L'interface est servie avec une politique de sécurité stricte (CSP `default-src 'self'`, aucun script ni style externe) ; les polices Newsreader et Manrope sont auto-hébergées dans `public/fonts/`.

## Application Android

Le dossier `android/` contient une application native (Java + AppCompat) qui affiche l'interface servie par le serveur dans une WebView. Le téléphone n'effectue aucune capture lui-même : il pilote un serveur Franck Book (hébergé sur Render/Docker, sur Vercel en mode serverless, ou lancé sur le PC en Wi-Fi/USB).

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

**Installer**

Sans câble USB : ouvrez <https://github.com/Sauidoued/franck-book/releases/latest/download/franck-book.apk> (ou l'URL du déploiement Vercel : <https://franck-book.vercel.app/app/franck-book.apk>) dans le navigateur du téléphone (ou, pour un serveur local, `http://<IP-du-PC>:3000/app/franck-book.apk`, adresse affichée dans la console du serveur), puis confirmez l'installation. Sur certains constructeurs (Xiaomi/HyperOS, par exemple), une autorisation d'installer des applications inconnues peut être demandée.

Avec un câble USB :

```powershell
adb install -r -g android\app\build\outputs\apk\release\app-release.apk
adb reverse tcp:3000 tcp:3000   # facultatif : utile seulement pour joindre le PC en USB
```

**Connexion au serveur (sans câble, ni `adb reverse`)**

1. **Serveur Vercel (serverless)** : l'application se connecte par défaut à **<https://franck-book.vercel.app>**, sans PC ni câble USB (les anciennes versions enregistraient une adresse locale : la version 1.2 bascule une fois pour toutes sur un serveur hébergé). Si l'adresse du service change, saisissez-la dans l'écran d'erreur, champ « Adresse du serveur » (par exemple `https://<projet>.onrender.com` pour utiliser le déploiement Render, qui a un meilleur trafic et permet généralement les captures ; attention : depuis l'IP Vercel, Scribd affiche un CAPTCHA « Client Challenge » et la capture échoue avec `VIEWER_UNAVAILABLE`). L'APK 1.3.1 se télécharge depuis <https://github.com/Sauidoued/franck-book/releases/latest/download/franck-book.apk> ou depuis la page des releases GitHub.
2. **Serveur local en Wi-Fi** : lancez Franck Book sur le PC (le serveur écoute déjà sur `0.0.0.0`), connectez le téléphone au même Wi-Fi, puis ouvrez l'application. Si le serveur par défaut est injoignable, l'application diffuse une recherche UDP (`FRANCKBOOK_DISCOVER`, port 41234) sur le réseau ; le serveur répond avec son port réel et l'application s'y connecte automatiquement. Le bouton **Rechercher sur le Wi-Fi** relance la recherche, et le champ « Adresse du serveur » permet de saisir `http://192.168.1.20:3000`. Autorisez Node.js dans le pare-feu Windows si nécessaire.
3. **PC en USB** : après `adb reverse tcp:3000 tcp:3000`, saisissez `http://127.0.0.1:3000` comme adresse du serveur.

**Comportement de l'application**

- Écran de chargement à l'effigie de Franck Book, puis interface web plein écran.
- Bouton **Coller** : le presse-papiers est lu côté Android puis transmis à l'interface (pont `ScribCaptureNative`).
- Téléchargement des PDF du serveur local/Render via `DownloadManager` vers `Téléchargements/Franck Book/<titre>-<id>.pdf`, avec notification et proposition d'ouverture dans la visionneuse PDF.
- Sur Vercel (PDF assemblé dans la page), l'interface transmet le fichier en base64 au pont natif `savePdfBase64` (APK 1.3.1) : il est enregistré dans `Téléchargements/Franck Book/` via `MediaStore`, puis une boîte de dialogue propose de l'ouvrir.
- Écran d'erreur natif si le serveur est injoignable, avec détail de l'erreur, champ « Adresse du serveur », bouton **Réessayer** et bouton **Rechercher sur le Wi-Fi**.
- La rotation de l'écran ne recharge pas la page ; le bouton Retour navigue dans l'historique de la WebView.

**Fonctionnement de la détection Wi-Fi**

Le serveur écoute les diffusions UDP sur le port 41234 (`server.js`) et l'application Android les émet (`ServerDiscovery.java`). À réception du paquet `FRANCKBOOK_DISCOVER`, il répond en unicast avec `{ "app": "franck-book", "port": <port réel> }`. La découverte est activée par défaut (`SCRIBCAPTURE_DISCOVERY=0` pour la couper).

## Limites et fonctionnement honnête

- **Aucun contournement** : Franck Book n'utilise pas de compte Scribd, ne retire pas les filigranes, ne débloque pas les aperçus et n'essaie pas de déjouer les protections du lecteur.
- **Documents restreints** : lorsqu'un document exige un abonnement ou un import avant la première page, la capture s'arrête avec le message « Document restreint par Scribd ». Si la demande de déverrouillage apparaît en cours de capture, Franck Book s'arrête à cette page et propose un **PDF partiel** (pages 1 à N sur M), dont le titre et le sujet mentionnent explicitement « PDF partiel ». Scribd peut aussi afficher cet écran de façon variable selon les documents, les périodes ou le nombre de requêtes : c'est un comportement du service, assumé et non contourné.
- **Ce que le lecteur n'affiche pas n'est pas capturé** : les pages masquées par un aperçu limité restent inaccessibles.
- **Qualité** : les pages sont des photographies du rendu Scribd (JPEG haute définition), pas le texte d'origine ; le PDF n'est donc pas interrogeable ni modifiable.
- **Ressources** : une capture à la fois sur le serveur local/Render, 500 pages maximum par défaut, rétention de 2 heures, PDF partiel d'un document long potentiellement volumineux.
- **Vercel (offre Hobby)** : 2 Go de RAM, 1 vCPU et 300 s maximum par fonction, avec des quotas mensuels (heures de CPU actif, invocations). Chaque lot relance Chromium ; les documents longs demandent plusieurs lots et le PDF est assemblé dans le navigateur, qui doit donc disposer de assez de mémoire pour les documents très volumineux.
- **Dépendance à Scribd** : le fonctionnement repose sur la structure actuelle du lecteur ; un changement de Scribd ou une vérification anti-robot peut empêcher la capture (le journal `SCRIBCAPTURE_DEBUG=1` aide alors au diagnostic).
- **Droits d'auteur** : utilisez Franck Book uniquement pour des documents que vous avez le droit de conserver ou d'imprimer. L'outil est un confort de numérisation, pas un moyen de diffusion d'œuvres protégées.

## Structure du projet

```text
.
├── demarrer.cmd              Lanceur Windows (vérifie Node, installe si besoin, démarre)
├── server.js                 Serveur Express : API, fichiers statiques, CSP, découverte Wi-Fi, APK
├── Dockerfile                Image de déploiement (Chromium inclus, prête pour Render/Cloud Run)
├── render.yaml               Blueprint Render (offre gratuite, HTTPS, health check /api/info)
├── vercel.json               Configuration Vercel (fonctions, build statique, en-têtes, redirection APK)
├── api/
│   ├── capture.js            Fonction serverless : capture d'un lot de pages en NDJSON streamé
│   └── info.js               Fonction serverless : GET /api/info
├── scripts/
│   └── build-vercel.js       Prépare dist-vercel/ (interface Vercel, polices, pdf-lib)
├── package.json              Dépendances : express, playwright-core, pdf-lib, @sparticuz/chromium
├── logo.png                  Logo source (1024 × 1024)
├── src/
│   ├── browser.js            Détection et lancement de Chrome / Edge headless (ou Chromium serverless)
│   ├── capture.js            Boucle de capture, détection des restrictions, PDF partiel
│   ├── serverless-capture.js Capture d'un lot de pages pour Vercel (sans assemblage PDF)
│   ├── jobs.js               File d'attente, statuts, progression, purge après 2 h
│   ├── pdf.js                Assemblage des captures JPEG en PDF (pdf-lib)
│   ├── url.js                Validation et normalisation des liens Scribd
│   └── errors.js             Erreurs applicatives (code, message, statut HTTP)
├── public/                   Interface web locale/Render (index.html, app.js) et Vercel (vercel.html, vercel-app.js)
├── tests/
│   ├── smoke.test.js         Tests de fumée (node:test), sans réseau ni navigateur
│   └── vercel.test.js        Tests du mode Vercel (validation API, build statique, CSP)
├── docs/                     Captures d'écran pour la documentation
├── android/                  Application Android (Gradle, Java, ressources)
│   ├── app/src/main/java/com/scribcapture/app/MainActivity.java
│   ├── app/src/main/java/com/scribcapture/app/ServerDiscovery.java
│   ├── app/src/main/res/     Icônes, layout, textes, thème
│   └── app/build.gradle      Configuration Android (minSdk 29, targetSdk 36)
└── data/                     Captures et PDF temporaires (ignoré par Git)
```

## Tests

```powershell
npm test
```

Les tests de fumée vérifient sans réseau ni navigateur : la validation des liens Scribd (cas valides, texte collé, domaines et chemins refusés), les noms de fichiers et l'en-tête `Content-Disposition`, le calcul des dimensions de page, l'assemblage d'un PDF à partir de plusieurs JPEG, puis l'API HTTP (information, page d'accueil et CSP, liste vide, requêtes invalides, captures inconnues). `tests/vercel.test.js` vérifie en plus les fonctions serverless (méthodes, JSON invalide, liens refusés, page invalide), la sortie statique `dist-vercel/` et la configuration `vercel.json` (CSP avec aperçus `blob:`, `maxDuration`, inclusion de Chromium, redirection APK).

La découverte Wi-Fi se teste à la main, serveur lancé :

```powershell
node -e "const s=require('dgram').createSocket('udp4');s.bind(0,()=>{s.setBroadcast(true);s.send(Buffer.from('FRANCKBOOK_DISCOVER'),41234,'255.255.255.255')});s.on('message',(m,r)=>{console.log(r.address,m.toString());s.close()})"
```

## Identifiants techniques

Le nom visible est **Franck Book** partout (interface, application Android, PDF, notifications). Certains identifiants conservent l'ancien nom `ScribCapture` pour rester compatibles avec les installations et les scripts existants :

- le nom de package Android `com.scribcapture.app` ;
- les variables d'environnement `SCRIBCAPTURE_*` et le dossier de données `data/jobs` ;
- le pont JavaScript `ScribCaptureNative` / `__scribcaptureReceiveClipboard` et les préférences Android `scribcapture` ;
- les messages de journal `[ScribCapture]`.
