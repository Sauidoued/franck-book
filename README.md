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
- [Déploiement web (Render / Docker)](#déploiement-web-render--docker)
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
- **Application Android** : le téléphone sert d'écran et de télécommande ; le moteur de capture tourne sur le serveur hébergé (Render, Docker, VPS…) ou sur le PC (Wi-Fi avec détection automatique, ou USB via `adb reverse`).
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
| `SCRIBCAPTURE_VIEWPORT_WIDTH` / `SCRIBCAPTURE_VIEWPORT_HEIGHT` | `1440` / `1000` (`512` / `384` en mode mémoire limitée) | Dimensions logiques de la fenêtre de capture. En mode mémoire limitée, ces valeurs sont plafonnées à 512 × 384. |
| `SCRIBCAPTURE_SCALE` | `2` (`1` en mode mémoire limitée) | Facteur d'échelle (deviceScaleFactor) des captures ; plafonné à 1 en mode mémoire limitée. |
| `SCRIBCAPTURE_JPEG_QUALITY` | `90` (`85` en mode mémoire limitée) | Qualité JPEG des captures (40 à 100). |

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

**Application Android** : par défaut, l'application se connecte au serveur web hébergé. Si celui-ci est injoignable, elle cherche automatiquement un serveur Franck Book sur le Wi-Fi local avant d'afficher l'écran d'erreur, où l'adresse du serveur reste modifiable.

## API HTTP locale

Le serveur expose une petite API JSON utilisée par l'interface web et l'application Android.

| Méthode | Route | Description |
| --- | --- | --- |
| `GET` | `/api/info` | Nom, version, navigateur détecté, limite de pages et adresses réseau locales (`lan`). |
| `GET` | `/app/franck-book.apk` | Télécharge l'APK Android 1.2. En local, sert l'APK release compilé dans `android/app/build/outputs/apk/release/` ; sur l'instance hébergée (sans dossier `android/`), redirige vers l'APK joint à la dernière release GitHub (`releases/latest/download/franck-book.apk`). |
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

Le dossier `android/` contient une application native (Java + AppCompat) qui affiche l'interface servie par le serveur dans une WebView. Le téléphone n'effectue aucune capture lui-même : il pilote un serveur Franck Book (hébergé sur Render/Docker, ou lancé sur le PC en Wi-Fi/USB).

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

Sans câble USB : ouvrez `https://franck-book.onrender.com/app/franck-book.apk` dans le navigateur du téléphone (ou, pour un serveur local, `http://<IP-du-PC>:3000/app/franck-book.apk`, adresse affichée dans la console du serveur), puis confirmez l'installation. Sur certains constructeurs (Xiaomi/HyperOS, par exemple), une autorisation d'installer des applications inconnues peut être demandée.

Avec un câble USB :

```powershell
adb install -r -g android\app\build\outputs\apk\release\app-release.apk
adb reverse tcp:3000 tcp:3000   # facultatif : utile seulement pour joindre le PC en USB
```

**Connexion au serveur (sans câble, ni `adb reverse`)**

1. **Serveur hébergé** : l'application se connecte par défaut à **<https://franck-book.onrender.com>**, sans PC ni câble USB (les anciennes versions enregistraient une adresse locale : la version 1.2 bascule une fois pour toutes sur le serveur hébergé). Si l'adresse du service change, saisissez-la dans l'écran d'erreur, champ « Adresse du serveur ». L'APK 1.2 se télécharge depuis <https://franck-book.onrender.com/app/franck-book.apk> ou depuis la page des releases GitHub.
2. **Serveur local en Wi-Fi** : lancez Franck Book sur le PC (le serveur écoute déjà sur `0.0.0.0`), connectez le téléphone au même Wi-Fi, puis ouvrez l'application. Si le serveur par défaut est injoignable, l'application diffuse une recherche UDP (`FRANCKBOOK_DISCOVER`, port 41234) sur le réseau ; le serveur répond avec son port réel et l'application s'y connecte automatiquement. Le bouton **Rechercher sur le Wi-Fi** relance la recherche, et le champ « Adresse du serveur » permet de saisir `http://192.168.1.20:3000`. Autorisez Node.js dans le pare-feu Windows si nécessaire.
3. **PC en USB** : après `adb reverse tcp:3000 tcp:3000`, saisissez `http://127.0.0.1:3000` comme adresse du serveur.

**Comportement de l'application**

- Écran de chargement à l'effigie de Franck Book, puis interface web plein écran.
- Bouton **Coller** : le presse-papiers est lu côté Android puis transmis à l'interface (pont `ScribCaptureNative`).
- Téléchargement des PDF via `DownloadManager` vers `Téléchargements/Franck Book/<titre>-<id>.pdf`, avec notification et proposition d'ouverture dans la visionneuse PDF.
- Écran d'erreur natif si le serveur est injoignable, avec détail de l'erreur, champ « Adresse du serveur », bouton **Réessayer** et bouton **Rechercher sur le Wi-Fi**.
- La rotation de l'écran ne recharge pas la page ; le bouton Retour navigue dans l'historique de la WebView.

**Fonctionnement de la détection Wi-Fi**

Le serveur écoute les diffusions UDP sur le port 41234 (`server.js`) et l'application Android les émet (`ServerDiscovery.java`). À réception du paquet `FRANCKBOOK_DISCOVER`, il répond en unicast avec `{ "app": "franck-book", "port": <port réel> }`. La découverte est activée par défaut (`SCRIBCAPTURE_DISCOVERY=0` pour la couper).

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
├── server.js                 Serveur Express : API, fichiers statiques, CSP, découverte Wi-Fi, APK
├── Dockerfile                Image de déploiement (Chromium inclus, prête pour Render/Cloud Run)
├── render.yaml               Blueprint Render (offre gratuite, HTTPS, health check /api/info)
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
│   ├── app/src/main/java/com/scribcapture/app/ServerDiscovery.java
│   ├── app/src/main/res/     Icônes, layout, textes, thème
│   └── app/build.gradle      Configuration Android (minSdk 29, targetSdk 36)
└── data/                     Captures et PDF temporaires (ignoré par Git)
```

## Tests

```powershell
npm test
```

Les tests de fumée vérifient sans réseau ni navigateur : la validation des liens Scribd (cas valides, texte collé, domaines et chemins refusés), les noms de fichiers et l'en-tête `Content-Disposition`, le calcul des dimensions de page, l'assemblage d'un PDF à partir de plusieurs JPEG, puis l'API HTTP (information, page d'accueil et CSP, liste vide, requêtes invalides, captures inconnues).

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
