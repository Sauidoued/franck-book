package com.scribcapture.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.text.TextUtils;
import android.util.Base64;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.TextView;
import android.widget.Toast;

import androidx.activity.OnBackPressedCallback;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.io.UnsupportedEncodingException;
import java.net.URLDecoder;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Coquille Android de Franck Book : affiche l'interface web servie par le
 * serveur local (ordinateur via adb reverse / Wi-Fi, ou téléphone) et ajoute
 * les ponts natifs : presse-papiers, téléchargement des PDF, adresse serveur.
 * Les identifiants techniques (package, pont JS, préférences) restent
 * « ScribCapture » pour ne pas casser la compatibilité.
 */
public class MainActivity extends AppCompatActivity {
    private static final String TAG = "ScribCapture";
    private static final String PREFS_NAME = "scribcapture";
    private static final String PREF_SERVER = "server_url";
    private static final String PREF_HOSTED_MIGRATED = "hosted_default_v2";
    // Serveur web hébergé (Vercel, mode serverless) : l'application s'y connecte par défaut,
    // sans PC ni câble USB. Le service Render ou un serveur local (Wi-Fi/USB) restent utilisables en secours.
    private static final String DEFAULT_SERVER = "https://franck-book.vercel.app";
    private static final int REQUEST_NOTIFICATIONS = 41;
    private static final String DOWNLOAD_SUBDIR = "Franck Book";

    private WebView webView;
    private View loadingOverlay;
    private View errorOverlay;
    private EditText serverInput;
    private TextView loadingServer;
    private TextView errorDetail;

    private SharedPreferences prefs;
    private final Handler handler = new Handler(Looper.getMainLooper());

    private String currentServer = DEFAULT_SERVER;
    private boolean mainFrameError = false;
    private long activeDownloadId = -1L;
    private String activeDownloadName = "";
    private boolean askedNotifications = false;

    // Recherche automatique du serveur sur le Wi-Fi (sans câble USB).
    private boolean discoveryAttempted = false;
    private boolean discovering = false;
    private int loadGeneration = 0;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);

        prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        // Les versions 1.0/1.1 enregistraient le serveur local (127.0.0.1 ou IP
        // Wi-Fi du PC) : on bascule une fois sur le serveur hébergé par défaut.
        if (!prefs.getBoolean(PREF_HOSTED_MIGRATED, false)) {
            prefs.edit()
                .putString(PREF_SERVER, DEFAULT_SERVER)
                .putBoolean(PREF_HOSTED_MIGRATED, true)
                .apply();
        }
        currentServer = prefs.getString(PREF_SERVER, DEFAULT_SERVER);

        View root = findViewById(R.id.root);
        loadingOverlay = findViewById(R.id.loading_overlay);
        errorOverlay = findViewById(R.id.error_overlay);
        loadingServer = findViewById(R.id.loading_server);
        errorDetail = findViewById(R.id.error_detail);
        serverInput = findViewById(R.id.server_input);
        webView = findViewById(R.id.webview);
        Button retryButton = findViewById(R.id.retry_button);
        Button discoverButton = findViewById(R.id.discover_button);

        setupEdgeToEdge(root);
        setupWebView();

        retryButton.setOnClickListener(v -> attemptRetry());
        discoverButton.setOnClickListener(v -> startDiscovery());
        serverInput.setOnEditorActionListener((v, actionId, event) -> {
            if (actionId == EditorInfo.IME_ACTION_GO || actionId == EditorInfo.IME_ACTION_DONE) {
                attemptRetry();
                return true;
            }
            return false;
        });

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (webView != null && webView.canGoBack()) {
                    webView.goBack();
                } else {
                    setEnabled(false);
                    getOnBackPressedDispatcher().onBackPressed();
                }
            }
        });

        loadServer(currentServer, true, true);
    }

    // ------------------------------------------------------------------------
    // Mise en page (edge-to-edge, encoches, clavier)
    // ------------------------------------------------------------------------

    private void setupEdgeToEdge(View root) {
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        getWindow().setNavigationBarContrastEnforced(false);

        ViewCompat.setOnApplyWindowInsetsListener(root, (view, windowInsets) -> {
            Insets bars = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            Insets ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime());
            view.setPadding(bars.left, bars.top, bars.right, Math.max(bars.bottom, ime.bottom));
            return windowInsets;
        });

        WindowInsetsControllerCompat controller =
            new WindowInsetsControllerCompat(getWindow(), root);
        controller.setAppearanceLightStatusBars(true);
        controller.setAppearanceLightNavigationBars(true);
    }

    // ------------------------------------------------------------------------
    // WebView
    // ------------------------------------------------------------------------

    @SuppressLint("SetJavaScriptEnabled")
    private void setupWebView() {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(false);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);

        if (BuildConfig.DEBUG) {
            // Permet d'inspecter la WebView avec chrome://inspect ou Playwright (adb forward).
            WebView.setWebContentsDebuggingEnabled(true);
        }

        webView.setBackgroundColor(ContextCompat.getColor(this, R.color.paper));
        webView.addJavascriptInterface(new NativeBridge(), "ScribCaptureNative");
        webView.setWebViewClient(new ScribWebViewClient());
        webView.setWebChromeClient(new ScribChromeClient());
        webView.setDownloadListener(this::handleDownload);
    }

    private class ScribWebViewClient extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (uri == null) return true;
            if (isServerOrigin(uri)) return false;

            String scheme = uri.getScheme();
            if ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception e) {
                    Log.w(TAG, "Impossible d'ouvrir le lien externe", e);
                }
            }
            return true;
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (mainFrameError) return;
            loadingOverlay.setVisibility(View.GONE);
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (!request.isForMainFrame()) return;
            mainFrameError = true;
            String detail = getString(
                R.string.error_detail,
                String.valueOf(error.getDescription()),
                error.getErrorCode()
            );
            // Serveur injoignable : avant d'afficher l'erreur, on cherche
            // automatiquement un serveur Franck Book sur le Wi-Fi.
            if (!discoveryAttempted) {
                startDiscovery();
                return;
            }
            showErrorOverlay(detail);
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse errorResponse) {
            if (!request.isForMainFrame()) return;
            int status = errorResponse.getStatusCode();
            if (status >= 400) {
                mainFrameError = true;
                showErrorOverlay(getString(R.string.error_http, status));
            }
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            ViewGroup parent = (ViewGroup) view.getParent();
            if (parent != null) parent.removeView(view);
            view.destroy();
            recreate();
            return true;
        }
    }

    private static class ScribChromeClient extends WebChromeClient {
        @Override
        public boolean onConsoleMessage(ConsoleMessage consoleMessage) {
            Log.d(
                TAG + "/Web",
                consoleMessage.message() + " (" + consoleMessage.sourceId() + ":" + consoleMessage.lineNumber() + ")"
            );
            return true;
        }
    }

    /** Pont JavaScript → Android : presse-papiers et téléchargement des PDF. */
    private class NativeBridge {
        @JavascriptInterface
        public void pasteFromClipboard() {
            runOnUiThread(() -> {
                if (webView == null) return;
                String text = readClipboardText();
                String script =
                    "window.__scribcaptureReceiveClipboard && window.__scribcaptureReceiveClipboard("
                        + JSONObject.quote(text)
                        + ");";
                webView.evaluateJavascript(script, null);
            });
        }

        /**
         * Télécharge un PDF du serveur local (bouton « Télécharger » et liens de
         * l'historique). Le DownloadListener de la WebView ne se déclenche pas
         * toujours pour les liens « download » : on enfile donc directement la
         * requête dans DownloadManager, après avoir validé l'adresse.
         */
        @JavascriptInterface
        public void downloadPdf(String url, String suggestedName) {
            runOnUiThread(() -> {
                if (webView == null || url == null) return;
                Uri uri = Uri.parse(url);
                if (!isServerOrigin(uri)) {
                    Toast.makeText(MainActivity.this, R.string.download_refused, Toast.LENGTH_LONG).show();
                    return;
                }
                String jobId = extractJobId(uri);
                if (jobId == null) return;
                String fileName = uniqueFileName(sanitizeFileName(suggestedName), jobId);
                enqueueDownload(uri, fileName, webView.getSettings().getUserAgentString());
            });
        }

        /**
         * Enregistre un PDF assemblé dans le navigateur (déploiement Vercel)
         * et transmis en base64 par l'interface. Le fichier est créé dans
         * Téléchargements/Franck Book via MediaStore, puis proposé à l'ouverture.
         */
        @JavascriptInterface
        public boolean savePdfBase64(final String base64, final String suggestedName) {
            if (base64 == null || base64.isEmpty() || base64.length() > 256 * 1024 * 1024) {
                return false;
            }
            runOnUiThread(() -> {
                if (webView == null) return;
                String pageUrl = webView.getUrl();
                if (pageUrl == null || !isServerOrigin(Uri.parse(pageUrl))) {
                    Toast.makeText(MainActivity.this, R.string.download_refused, Toast.LENGTH_LONG).show();
                    return;
                }
                final String fileName = uniqueFileName(sanitizeFileName(suggestedName), null);
                Toast.makeText(MainActivity.this, R.string.download_started, Toast.LENGTH_SHORT).show();
                new Thread(() -> writePdfBase64ToDownloads(base64, fileName), "franck-book-save").start();
            });
            return true;
        }
    }

    private String readClipboardText() {
        try {
            ClipboardManager manager = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            if (manager == null || !manager.hasPrimaryClip()) return "";
            ClipData clip = manager.getPrimaryClip();
            if (clip == null || clip.getItemCount() == 0) return "";
            CharSequence text = clip.getItemAt(0).coerceToText(this);
            return text == null ? "" : text.toString();
        } catch (Exception e) {
            Log.w(TAG, "Lecture du presse-papiers impossible", e);
            return "";
        }
    }

    // ------------------------------------------------------------------------
    // Adresse du serveur
    // ------------------------------------------------------------------------

    private void loadServer(String rawUrl, boolean save, boolean allowDiscovery) {
        String normalized = normalizeServerUrl(rawUrl);
        if (normalized == null) normalized = DEFAULT_SERVER;
        currentServer = normalized;
        loadGeneration += 1;
        discoveryAttempted = !allowDiscovery;
        discovering = false;
        if (save) prefs.edit().putString(PREF_SERVER, currentServer).apply();

        mainFrameError = false;
        errorOverlay.setVisibility(View.GONE);
        errorDetail.setVisibility(View.GONE);
        serverInput.setText(currentServer);
        loadingServer.setText(getString(R.string.loading_server, currentServer));
        loadingOverlay.setVisibility(View.VISIBLE);
        webView.loadUrl(currentServer + "/");
    }

    private void attemptRetry() {
        String normalized = normalizeServerUrl(serverInput.getText().toString());
        if (normalized == null) {
            Toast.makeText(this, R.string.error_invalid_url, Toast.LENGTH_LONG).show();
            serverInput.requestFocus();
            return;
        }
        hideKeyboard();
        // L'adresse saisie est essayée d'abord ; si elle échoue, la recherche
        // automatique sur le Wi-Fi prend le relais.
        loadServer(normalized, true, true);
    }

    /** Cherche le serveur Franck Book sur le Wi-Fi local, sans bloquer l'interface. */
    private void startDiscovery() {
        if (discovering) return;
        discovering = true;
        discoveryAttempted = true;
        mainFrameError = true;
        loadGeneration += 1;
        final int generation = loadGeneration;
        hideKeyboard();

        errorOverlay.setVisibility(View.GONE);
        errorDetail.setVisibility(View.GONE);
        loadingServer.setText(R.string.searching_server);
        loadingOverlay.setVisibility(View.VISIBLE);

        final Context appContext = getApplicationContext();
        new Thread(() -> {
            final String found = ServerDiscovery.discover(appContext);
            runOnUiThread(() -> {
                discovering = false;
                if (isFinishing() || isDestroyed() || generation != loadGeneration) return;
                if (found != null) {
                    // Serveur trouvé : on l'enregistre pour les prochains lancements.
                    loadServer(found, true, false);
                } else {
                    mainFrameError = true;
                    showErrorOverlay(getString(R.string.error_discovery));
                }
            });
        }, "franck-book-discovery").start();
    }

    private void showErrorOverlay(String detail) {
        loadingOverlay.setVisibility(View.GONE);
        errorOverlay.setVisibility(View.VISIBLE);
        if (!TextUtils.isEmpty(detail)) {
            errorDetail.setText(detail);
            errorDetail.setVisibility(View.VISIBLE);
        } else {
            errorDetail.setVisibility(View.GONE);
        }
        if (!currentServer.equals(serverInput.getText().toString())) {
            serverInput.setText(currentServer);
        }
    }

    private String normalizeServerUrl(String raw) {
        if (raw == null) return null;
        String value = raw.trim();
        if (value.isEmpty()) return null;
        if (!value.matches("(?i)^https?://.*")) value = "http://" + value;

        try {
            Uri uri = Uri.parse(value);
            String scheme = uri.getScheme();
            String host = uri.getHost();
            if (scheme == null || host == null || host.isEmpty() || host.contains(" ")) return null;
            if (!scheme.equalsIgnoreCase("http") && !scheme.equalsIgnoreCase("https")) return null;

            int port = effectivePort(uri);
            if (port < 1 || port > 65535) return null;

            String lowerScheme = scheme.toLowerCase(Locale.ROOT);
            boolean defaultPort = ("http".equals(lowerScheme) && port == 80) || ("https".equals(lowerScheme) && port == 443);
            String normalizedHost = host.toLowerCase(Locale.ROOT);
            return defaultPort
                ? lowerScheme + "://" + normalizedHost
                : lowerScheme + "://" + normalizedHost + ":" + port;
        } catch (Exception e) {
            return null;
        }
    }

    private int effectivePort(Uri uri) {
        int port = uri.getPort();
        if (port != -1) return port;
        return "https".equalsIgnoreCase(uri.getScheme()) ? 443 : 80;
    }

    private boolean isServerOrigin(Uri uri) {
        if (uri == null) return false;
        Uri base = Uri.parse(currentServer);
        return base.getScheme() != null
            && uri.getScheme() != null
            && base.getScheme().equalsIgnoreCase(uri.getScheme())
            && base.getHost() != null
            && base.getHost().equalsIgnoreCase(uri.getHost())
            && effectivePort(base) == effectivePort(uri);
    }

    private void hideKeyboard() {
        View focus = getCurrentFocus();
        if (focus == null) focus = serverInput;
        InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
        if (imm != null) imm.hideSoftInputFromWindow(focus.getWindowToken(), 0);
        focus.clearFocus();
    }

    // ------------------------------------------------------------------------
    // Téléchargement des PDF
    // ------------------------------------------------------------------------

    private void handleDownload(String url, String userAgent, String contentDisposition, String mimetype, long contentLength) {
        Uri uri = Uri.parse(url);
        if (!isServerOrigin(uri)) {
            Toast.makeText(this, R.string.download_refused, Toast.LENGTH_LONG).show();
            return;
        }

        String jobId = extractJobId(uri);
        String fileName = uniqueFileName(guessFileName(uri, contentDisposition), jobId);
        enqueueDownload(uri, fileName, userAgent);
    }

    private void enqueueDownload(Uri uri, String fileName, String userAgent) {
        try {
            DownloadManager.Request request = new DownloadManager.Request(uri);
            request.setMimeType("application/pdf");
            request.setTitle(fileName);
            request.setDescription("Franck Book");
            request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            request.setDestinationInExternalPublicDir(
                Environment.DIRECTORY_DOWNLOADS,
                DOWNLOAD_SUBDIR + "/" + fileName
            );
            if (!TextUtils.isEmpty(userAgent)) request.addRequestHeader("User-Agent", userAgent);

            DownloadManager manager = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
            if (manager == null) {
                Toast.makeText(this, R.string.download_start_error, Toast.LENGTH_LONG).show();
                return;
            }

            activeDownloadId = manager.enqueue(request);
            activeDownloadName = fileName;
            Toast.makeText(this, R.string.download_started, Toast.LENGTH_SHORT).show();
            askNotificationPermission();

            handler.removeCallbacks(pollDownloadRunnable);
            handler.postDelayed(pollDownloadRunnable, 400);
        } catch (Exception e) {
            Log.e(TAG, "Échec du lancement du téléchargement", e);
            Toast.makeText(this, R.string.download_start_error, Toast.LENGTH_LONG).show();
        }
    }

    private final Runnable pollDownloadRunnable = new Runnable() {
        @Override
        public void run() {
            if (activeDownloadId == -1L) return;

            DownloadManager manager = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
            if (manager == null) {
                activeDownloadId = -1L;
                return;
            }

            boolean keepPolling = true;
            try (Cursor cursor = manager.query(new DownloadManager.Query().setFilterById(activeDownloadId))) {
                if (cursor != null && cursor.moveToFirst()) {
                    int status = cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));

                    if (status == DownloadManager.STATUS_SUCCESSFUL) {
                        long id = activeDownloadId;
                        String doneName = activeDownloadName;
                        activeDownloadId = -1L;
                        keepPolling = false;
                        showDownloadDoneDialog(id, doneName);
                    } else if (status == DownloadManager.STATUS_FAILED) {
                        int reason = cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_REASON));
                        activeDownloadId = -1L;
                        keepPolling = false;
                        Toast.makeText(
                            MainActivity.this,
                            getString(R.string.download_failed, reason),
                            Toast.LENGTH_LONG
                        ).show();
                    }
                }
            } catch (Exception e) {
                Log.w(TAG, "Suivi du téléchargement impossible", e);
            }

            if (keepPolling) handler.postDelayed(this, 500);
        }
    };

    private void showDownloadDoneDialog(long downloadId, String fileName) {
        if (isFinishing() || isDestroyed()) return;
        new AlertDialog.Builder(this)
            .setTitle(R.string.download_done_title)
            .setMessage(getString(R.string.download_done_message, fileName))
            .setPositiveButton(R.string.action_open, (dialog, which) -> openDownloadedFile(downloadId))
            .setNegativeButton(R.string.action_close, null)
            .show();
    }

    private void openDownloadedFile(long downloadId) {
        try {
            DownloadManager manager = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
            Uri uri = manager == null ? null : manager.getUriForDownloadedFile(downloadId);
            if (uri == null) {
                Toast.makeText(this, R.string.pdf_unavailable, Toast.LENGTH_LONG).show();
                return;
            }
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, "application/pdf");
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (Exception e) {
            Log.w(TAG, "Ouverture du PDF impossible", e);
            Toast.makeText(this, R.string.no_pdf_app, Toast.LENGTH_LONG).show();
        }
    }

    private void writePdfBase64ToDownloads(String base64, String fileName) {
        Uri savedUri = null;
        try {
            byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
            if (bytes.length < 5
                || bytes[0] != '%'
                || bytes[1] != 'P'
                || bytes[2] != 'D'
                || bytes[3] != 'F'
                || bytes[4] != '-') {
                throw new IOException("Contenu PDF invalide");
            }

            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, fileName);
            values.put(MediaStore.MediaColumns.MIME_TYPE, "application/pdf");
            values.put(
                MediaStore.MediaColumns.RELATIVE_PATH,
                Environment.DIRECTORY_DOWNLOADS + "/" + DOWNLOAD_SUBDIR
            );
            values.put(MediaStore.MediaColumns.IS_PENDING, 1);

            ContentResolver resolver = getContentResolver();
            savedUri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (savedUri == null) throw new IOException("Insertion MediaStore refusée");

            try (OutputStream out = resolver.openOutputStream(savedUri, "w")) {
                if (out == null) throw new IOException("Flux de sortie indisponible");
                out.write(bytes);
                out.flush();
            }

            ContentValues publish = new ContentValues();
            publish.put(MediaStore.MediaColumns.IS_PENDING, 0);
            resolver.update(savedUri, publish, null, null);

            final Uri openUri = savedUri;
            savedUri = null;
            final String sizeLabel = Math.max(1, Math.round(bytes.length / 1024f)) + " Ko";
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed()) return;
                new AlertDialog.Builder(this)
                    .setTitle(R.string.download_done_title)
                    .setMessage(getString(R.string.download_done_message, fileName) + " (" + sizeLabel + ")")
                    .setPositiveButton(R.string.action_open, (dialog, which) -> openLocalPdf(openUri))
                    .setNegativeButton(R.string.action_close, null)
                    .show();
            });
        } catch (Exception e) {
            Log.e(TAG, "Échec de l'enregistrement du PDF", e);
            if (savedUri != null) {
                try {
                    getContentResolver().delete(savedUri, null, null);
                } catch (Exception ignored) {
                    // Nettoyage facultatif de l'entrée MediaStore incomplète.
                }
            }
            runOnUiThread(() ->
                Toast.makeText(MainActivity.this, R.string.download_start_error, Toast.LENGTH_LONG).show()
            );
        }
    }

    private void openLocalPdf(Uri uri) {
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, "application/pdf");
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (Exception e) {
            Log.w(TAG, "Ouverture du PDF impossible", e);
            Toast.makeText(this, R.string.no_pdf_app, Toast.LENGTH_LONG).show();
        }
    }

    private void askNotificationPermission() {
        if (askedNotifications) return;
        askedNotifications = true;
        if (Build.VERSION.SDK_INT >= 33
            && ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, REQUEST_NOTIFICATIONS);
        }
    }

    private String guessFileName(Uri uri, String contentDisposition) {
        String name = null;

        if (!TextUtils.isEmpty(contentDisposition)) {
            Matcher star = Pattern.compile("filename\\*\\s*=\\s*[^']*''([^;]+)", Pattern.CASE_INSENSITIVE)
                .matcher(contentDisposition);
            if (star.find()) {
                try {
                    name = URLDecoder.decode(star.group(1).trim().replace("\"", ""), "UTF-8");
                } catch (UnsupportedEncodingException | IllegalArgumentException ignored) {
                    name = null;
                }
            }
            if (TextUtils.isEmpty(name)) {
                Matcher plain = Pattern.compile("filename\\s*=\\s*\"([^\"]+)\"", Pattern.CASE_INSENSITIVE)
                    .matcher(contentDisposition);
                if (plain.find()) name = plain.group(1).trim();
            }
            if (TextUtils.isEmpty(name)) {
                Matcher bare = Pattern.compile("filename\\s*=\\s*([^;\\s]+)", Pattern.CASE_INSENSITIVE)
                    .matcher(contentDisposition);
                if (bare.find()) name = bare.group(1).trim();
            }
        }

        return sanitizeFileName(name);
    }

    /** Nettoie un nom de fichier (titre du document ou nom fourni par le serveur). */
    private String sanitizeFileName(String raw) {
        String name = raw == null ? "" : raw;
        name = name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").trim();
        while (name.startsWith(".")) name = name.substring(1);
        name = name.trim();
        if (name.toLowerCase(Locale.ROOT).endsWith(".pdf")) {
            name = name.substring(0, name.length() - 4).trim();
        }
        if (name.length() > 90) name = name.substring(0, 90).trim();
        if (name.isEmpty()) name = "franck-book";
        return name + ".pdf";
    }

    /** Ajoute l'identifiant du job avant « .pdf » pour ne jamais écraser un fichier existant. */
    private String uniqueFileName(String name, String jobId) {
        int dot = name.toLowerCase(Locale.ROOT).lastIndexOf(".pdf");
        String base = dot > 0 ? name.substring(0, dot) : name;
        String stem = TextUtils.isEmpty(jobId) ? base : base + "-" + jobId;
        String candidate = stem + ".pdf";
        try {
            File dir = new File(
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                DOWNLOAD_SUBDIR
            );
            int n = 2;
            while (new File(dir, candidate).exists()) {
                candidate = stem + " (" + n + ").pdf";
                n += 1;
            }
        } catch (Exception ignored) {
            // Vérification facultative : en cas d'échec on garde le nom simple.
        }
        return candidate;
    }

    private String extractJobId(Uri uri) {
        List<String> segments = uri.getPathSegments();
        if (segments != null && segments.size() >= 3) {
            int jobsIndex = segments.size() - 3;
            if ("jobs".equals(segments.get(jobsIndex)) && "pdf".equals(segments.get(segments.size() - 1))) {
                String id = segments.get(jobsIndex + 1);
                if (id.matches("[A-Za-z0-9_-]{4,32}")) return id;
            }
        }
        return null;
    }

    // ------------------------------------------------------------------------
    // Cycle de vie
    // ------------------------------------------------------------------------

    @Override
    protected void onPause() {
        super.onPause();
        if (webView != null) webView.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) webView.onResume();
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        if (webView != null) {
            ViewGroup parent = (ViewGroup) webView.getParent();
            if (parent != null) parent.removeView(webView);
            webView.removeJavascriptInterface("ScribCaptureNative");
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
