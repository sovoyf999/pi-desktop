package dev.pidesktop;

import android.app.Activity;
import java.util.Locale;
import android.content.pm.PackageManager;
import android.speech.SpeechRecognizer;
import android.speech.RecognizerIntent;
import android.speech.RecognitionListener;
import android.Manifest;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.DialogInterface;
import android.content.ServiceConnection;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.util.Base64;
import android.util.JsonReader;
import android.util.JsonWriter;
import android.util.Log;
import android.view.WindowManager;
import android.view.View;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.JsResult;
import android.webkit.JsPromptResult;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import android.widget.EditText;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.io.StringWriter;
import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

public class MainActivity extends Activity implements PiService.Listener {

    private WebView web;
    private PiService service;
    private boolean bound;
    private volatile boolean pageReady;
    private volatile boolean pageLoaded;
    private final StringBuilder diag = new StringBuilder();
    private int pendingCols = 80;
    private int pendingRows = 24;
    private volatile boolean wantRpc;
    private volatile boolean wantTty;
    private ValueCallback<Uri[]> filePathCallback;
    private SpeechRecognizer recognizer;
    private volatile boolean voiceWanted;
    private static final int REQ_PICK_FILE = 1001;
    private static final int REQ_CAMERA = 1002;
    private static final int REQ_AUDIO = 1003;

    private final ServiceConnection conn = new ServiceConnection() {
        @Override
        public void onServiceConnected(ComponentName name, IBinder binder) {
            service = ((PiService.LocalBinder) binder).getService();
            bound = true;
            d("service connected");
            service.setListener(MainActivity.this);
            if (wantRpc) {
                service.startRpc();
            } else if (wantTty) {
                service.ensureStarted(pendingCols, pendingRows);
            }
        }

        @Override
        public void onServiceDisconnected(ComponentName name) {
            d("service disconnected");
            service = null;
            bound = false;
        }
    };

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        d("onCreate");
        getWindow().setBackgroundDrawable(new ColorDrawable(Color.rgb(11, 11, 12)));

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setMediaPlaybackRequiresUserGesture(true);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        s.setTextZoom(100);
        web.setBackgroundColor(Color.rgb(11, 11, 12));
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage cm) {
                d("console: " + cm.message() + " @" + cm.lineNumber());
                return true;
            }

            @Override
            public boolean onJsAlert(WebView view, String url, String message, final JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                        .setMessage(message == null ? "" : message)
                        .setPositiveButton("好", new DialogInterface.OnClickListener() {
                            @Override public void onClick(DialogInterface d, int w) { result.confirm(); }
                        })
                        .setOnCancelListener(new DialogInterface.OnCancelListener() {
                            @Override public void onCancel(DialogInterface d) { result.cancel(); }
                        })
                        .show();
                return true;
            }

            @Override
            public boolean onJsConfirm(WebView view, String url, String message, final JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                        .setMessage(message == null ? "" : message)
                        .setPositiveButton("确定", new DialogInterface.OnClickListener() {
                            @Override public void onClick(DialogInterface d, int w) { result.confirm(); }
                        })
                        .setNegativeButton("取消", new DialogInterface.OnClickListener() {
                            @Override public void onClick(DialogInterface d, int w) { result.cancel(); }
                        })
                        .setOnCancelListener(new DialogInterface.OnCancelListener() {
                            @Override public void onCancel(DialogInterface d) { result.cancel(); }
                        })
                        .show();
                return true;
            }

            @Override
            public boolean onJsPrompt(WebView view, String url, String message, String defaultValue, final JsPromptResult result) {
                final EditText input = new EditText(MainActivity.this);
                input.setText(defaultValue == null ? "" : defaultValue);
                input.setSelection(input.getText().length());
                new AlertDialog.Builder(MainActivity.this)
                        .setMessage(message == null ? "" : message)
                        .setView(input)
                        .setPositiveButton("确定", new DialogInterface.OnClickListener() {
                            @Override public void onClick(DialogInterface d, int w) { result.confirm(input.getText().toString()); }
                        })
                        .setNegativeButton("取消", new DialogInterface.OnClickListener() {
                            @Override public void onClick(DialogInterface d, int w) { result.cancel(); }
                        })
                        .setOnCancelListener(new DialogInterface.OnCancelListener() {
                            @Override public void onCancel(DialogInterface d) { result.cancel(); }
                        })
                        .show();
                return true;
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> cb, FileChooserParams params) {
                if (filePathCallback != null) filePathCallback.onReceiveValue(null);
                filePathCallback = cb;
                try {
                    Intent i = params.createIntent();
                    i.addCategory(Intent.CATEGORY_OPENABLE);
                    startActivityForResult(i, REQ_PICK_FILE);
                    return true;
                } catch (Throwable t) {
                    filePathCallback = null;
                    return false;
                }
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request == null ? null : request.getUrl();
                String url = uri == null ? "" : uri.toString();
                if (url.startsWith("file:///android_asset/") || url.equals("about:blank")) {
                    return false;
                }
                openExternalUrl(url);
                return true;
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                if (url == null) return true;
                if (url.startsWith("file:///android_asset/") || url.equals("about:blank")) {
                    return false;
                }
                openExternalUrl(url);
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                pageLoaded = true;
                flushDiag();
                d("page finished: " + url);
                new Handler(Looper.getMainLooper()).postDelayed(new Runnable() {
                    @Override
                    public void run() {
                        if (!pageReady) {
                            d("page loaded but bridge.ready was not called");
                        }
                    }
                }, 5000);
            }
        });
        web.addJavascriptInterface(new Bridge(), "AndroidBridge");
        setContentView(web);
        web.loadUrl("file:///android_asset/index.html");

        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        try {
            ComponentName cn = startService(new Intent(this, PiService.class));
            d("startService -> " + cn);
        } catch (Throwable t) {
            d("startService failed: " + t);
        }
        try {
            boolean ok = bindService(new Intent(this, PiService.class), conn, Context.BIND_AUTO_CREATE);
            d("bindService -> " + ok);
        } catch (Throwable t) {
            d("bindService failed: " + t);
        }

        if (Build.VERSION.SDK_INT >= 33) {
            try {
                requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 1);
            } catch (Throwable ignored) {
            }
        }
    }

    private void startVoiceRecognition() {
        runOnUiThread(new Runnable() {
            @Override public void run() {
                try {
                    if (recognizer == null) {
                        recognizer = SpeechRecognizer.createSpeechRecognizer(MainActivity.this);
                        recognizer.setRecognitionListener(new RecognitionListener() {
                            @Override public void onReadyForSpeech(Bundle params) {}
                            @Override public void onBeginningOfSpeech() {}
                            @Override public void onRmsChanged(float rmsdB) {}
                            @Override public void onBufferReceived(byte[] buffer) {}
                            @Override public void onEndOfSpeech() {}
                            @Override public void onError(int error) {
                                voiceWanted = false;
                                js("window.piVoiceError && window.piVoiceError(" + quote("语音识别失败（" + error + "）") + ")");
                            }
                            @Override public void onResults(Bundle results) {
                                voiceWanted = false;
                                String text = firstResult(results);
                                js("window.piVoice && window.piVoice(" + quote(text) + ",true)");
                            }
                            @Override public void onPartialResults(Bundle partialResults) {
                                String text = firstResult(partialResults);
                                if (text.length() > 0) js("window.piVoice && window.piVoice(" + quote(text) + ",false)");
                            }
                            @Override public void onEvent(int eventType, Bundle params) {}
                        });
                    }
                    voiceWanted = true;
                    Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
                    i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
                    i.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
                    i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, Locale.getDefault().toLanguageTag());
                    recognizer.startListening(i);
                } catch (Throwable t) {
                    voiceWanted = false;
                    toast("语音识别不可用：" + t.getMessage());
                }
            }
        });
    }

    private static String firstResult(Bundle b) {
        if (b == null) return "";
        java.util.ArrayList<String> xs = b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        if (xs == null || xs.isEmpty()) return "";
        return xs.get(0) == null ? "" : xs.get(0);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        if (requestCode == REQ_AUDIO) {
            if (grantResults != null && grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) startVoiceRecognition();
            else toast("没有录音权限");
            return;
        }
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_PICK_FILE) {
            ValueCallback<Uri[]> cb = filePathCallback;
            filePathCallback = null;
            if (cb != null) cb.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data));
            return;
        }
        if (requestCode == REQ_CAMERA) {
            if (resultCode == RESULT_OK && data != null) {
                Object o = data.getExtras() == null ? null : data.getExtras().get("data");
                if (o instanceof Bitmap) {
                    try {
                        ByteArrayOutputStream bos = new ByteArrayOutputStream();
                        ((Bitmap) o).compress(Bitmap.CompressFormat.JPEG, 82, bos);
                        final String b64 = Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
                        runOnUiThread(new Runnable() {
                            @Override public void run() {
                                js("window.piImage && window.piImage('" + b64 + "','image/jpeg','camera.jpg')");
                            }
                        });
                    } catch (Throwable ignored) {
                    }
                }
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    protected void onDestroy() {
        try { if (recognizer != null) { recognizer.destroy(); recognizer = null; } } catch (Throwable ignored) {}
        super.onDestroy();
        d("onDestroy");
        if (service != null) {
            service.setListener(null);
        }
        if (!pageReady) {
            try {
                stopService(new Intent(this, PiService.class));
            } catch (Throwable ignored) {
            }
        }
        if (bound) {
            try {
                unbindService(conn);
            } catch (Throwable ignored) {
            }
            bound = false;
        }
        service = null;
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (service != null) {
            service.wake();
        }
        if (pageReady) {
            js("window.piFit()");
        }
    }

    @Override
    public void onBackPressed() {
        if (web == null) {
            moveTaskToBack(true);
            return;
        }
        try {
            web.evaluateJavascript("window.piBack ? window.piBack() : false", new ValueCallback<String>() {
                @Override
                public void onReceiveValue(String value) {
                    if (!"true".equals(value)) {
                        moveTaskToBack(true);
                    }
                }
            });
        } catch (Throwable t) {
            moveTaskToBack(true);
        }
    }

    private void js(final String code) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (isFinishing() || isDestroyed()) return;
                if (web != null) {
                    try {
                        web.evaluateJavascript(code, null);
                    } catch (Throwable ignored) {
                    }
                }
            }
        });
    }

    @Override
    public void onOutput(String b64) {
        js("window.piWrite(\"" + b64 + "\")");
    }

    @Override
    public void onBoot(String msg) {
        js("window.piBoot(" + quote(msg) + ")");
    }

    @Override
    public void onState(String state, String detail) {
        js("window.piState(" + quote(state) + "," + quote(detail) + ")");
    }

    @Override
    public void onRpcLine(String b64) {
        js("window.piRpc && window.piRpc(\"" + b64 + "\")");
    }

    @Override
    public void onRpcLog(String line) {
        js("window.piRpcLog && window.piRpcLog(" + quote(line) + ")");
    }

    @Override
    public void onRpcState(String state, String detail) {
        js("window.piRpcState && window.piRpcState(" + quote(state) + "," + quote(detail) + ")");
    }

    @Override
    public void onAuthLine(String text) {
        js("window.piAuthLine && window.piAuthLine(" + quote(text) + ")");
    }

    @Override
    public void onAuthState(String state, String detail) {
        js("window.piAuthState && window.piAuthState(" + quote(state) + "," + quote(detail) + ")");
    }

    private static int clampCols(int c) {
        if (c < 20) return 80;
        if (c > 400) return 400;
        return c;
    }

    private static int clampRows(int r) {
        if (r < 5) return 24;
        if (r > 200) return 200;
        return r;
    }

    private void flushDiag() {
        String backlog;
        synchronized (diag) {
            backlog = diag.toString();
        }
        if (backlog.length() == 0) return;
        for (String line : backlog.split("\n")) {
            if (line.length() > 0) {
                js("window.piLog && window.piLog(" + quote(line) + ")");
            }
        }
    }

    private void d(String s) {
        Log.i("PiDesktop", s);
        try {
            File dir = new File(getFilesDir(), "home");
            if (!dir.isDirectory()) dir.mkdirs();
            File f = new File(dir, "pi-ui.log");
            if (f.length() > 2L * 1024 * 1024) f.delete();
            FileOutputStream out = new FileOutputStream(f, true);
            try {
                out.write((new java.text.SimpleDateFormat("MM-dd HH:mm:ss").format(new java.util.Date()) + " " + s + "\n").getBytes("UTF-8"));
            } finally {
                out.close();
            }
        } catch (Throwable ignored) {
        }
        synchronized (diag) {
            diag.append(s).append('\n');
            if (diag.length() > 12000) {
                diag.delete(0, diag.length() - 12000);
            }
        }
        if (pageLoaded) {
            js("window.piLog && window.piLog(" + quote(s) + ")");
        }
    }

    private static Object readJson(JsonReader r) throws IOException {
        switch (r.peek()) {
            case BEGIN_OBJECT: {
                Map<String, Object> m = new LinkedHashMap<String, Object>();
                r.beginObject();
                while (r.hasNext()) {
                    String name = r.nextName();
                    m.put(name, readJson(r));
                }
                r.endObject();
                return m;
            }
            case BEGIN_ARRAY: {
                List<Object> list = new ArrayList<Object>();
                r.beginArray();
                while (r.hasNext()) list.add(readJson(r));
                r.endArray();
                return list;
            }
            case STRING:
                return r.nextString();
            case NUMBER:
                return new BigDecimal(r.nextString());
            case BOOLEAN:
                return r.nextBoolean();
            case NULL:
                r.nextNull();
                return null;
            default:
                throw new IOException("unexpected json token");
        }
    }

    private static void writeJson(JsonWriter w, Object v) throws IOException {
        if (v == null) {
            w.nullValue();
        } else if (v instanceof Map) {
            w.beginObject();
            for (Object o : ((Map<?, ?>) v).entrySet()) {
                Map.Entry<?, ?> e = (Map.Entry<?, ?>) o;
                w.name(String.valueOf(e.getKey()));
                writeJson(w, e.getValue());
            }
            w.endObject();
        } else if (v instanceof List) {
            w.beginArray();
            for (Object item : (List<?>) v) writeJson(w, item);
            w.endArray();
        } else if (v instanceof Boolean) {
            w.value(((Boolean) v).booleanValue());
        } else if (v instanceof BigDecimal) {
            w.value((BigDecimal) v);
        } else if (v instanceof Number) {
            w.value((Number) v);
        } else {
            w.value(String.valueOf(v));
        }
    }

    private static String readText(File f) throws IOException {
        FileInputStream in = new FileInputStream(f);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        try {
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        } finally {
            in.close();
        }
        return new String(out.toByteArray(), "UTF-8");
    }

    private void openExternalUrl(String url) {
        try {
            Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
        } catch (Throwable ignored) {
        }
    }

    private void toast(final String s) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                Toast.makeText(MainActivity.this, s, Toast.LENGTH_SHORT).show();
            }
        });
    }

    private static String quote(String s) {
        if (s == null) return "null";
        StringBuilder b = new StringBuilder("\"");
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"':
                    b.append("\\\"");
                    break;
                case '\\':
                    b.append("\\\\");
                    break;
                case '\n':
                    b.append("\\n");
                    break;
                case '\r':
                    b.append("\\r");
                    break;
                case '\t':
                    b.append("\\t");
                    break;
                default:
                    if (c < 0x20) {
                        String h = Integer.toHexString(c);
                        b.append("\\u");
                        for (int k = h.length(); k < 4; k++) b.append('0');
                        b.append(h);
                    } else {
                        b.append(c);
                    }
            }
        }
        return b.append('"').toString();
    }

    class Bridge {
        @JavascriptInterface
        public void ready(final int cols, final int rows) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    pageReady = true;
                    pendingCols = clampCols(cols);
                    pendingRows = clampRows(rows);
                    flushDiag();
                    d("bridge ready " + pendingCols + "x" + pendingRows);
                    if (wantRpc && service != null) service.startRpc();
                    if (wantTty && service != null) service.ensureStarted(pendingCols, pendingRows);
                }
            });
        }

        @JavascriptInterface
        public void startOAuth(final String provider) {
            wantRpc = false;
            wantTty = false;
            PiService s = service;
            if (s == null) {
                toast("服务还没连上，请稍后重试");
                return;
            }
            s.startOAuth(provider);
            d("startOAuth " + provider);
        }

        @JavascriptInterface
        public void authInput(final String text) {
            PiService s = service;
            if (s != null) s.authInput(text);
        }

        @JavascriptInterface
        public void authCancel() {
            PiService s = service;
            if (s != null) s.authCancel();
            d("authCancel");
        }

        @JavascriptInterface
        public String saveApiKey(final String provider, final String key) {
            if (provider == null || !provider.matches("[a-z0-9-]+")) {
                return "error: 无效的 provider";
            }
            if (key == null || key.trim().length() == 0) {
                return "error: API Key 不能为空";
            }
            try {
                File dir = new File(getFilesDir(), "home/.pi/agent");
                if (!dir.isDirectory() && !dir.mkdirs()) {
                    return "error: 无法创建配置目录";
                }
                File f = new File(dir, "auth.json");
                Map<String, Object> root = new LinkedHashMap<String, Object>();
                if (f.isFile() && f.length() > 0) {
                    JsonReader r = new JsonReader(new InputStreamReader(new FileInputStream(f), "UTF-8"));
                    Object parsed;
                    try {
                        parsed = readJson(r);
                    } finally {
                        r.close();
                    }
                    if (parsed instanceof Map) {
                        //noinspection unchecked
                        root = (Map<String, Object>) parsed;
                    }
                }
                Map<String, Object> cred = new LinkedHashMap<String, Object>();
                cred.put("type", "api_key");
                cred.put("key", key.trim());
                root.put(provider, cred);

                File tmp = new File(dir, "auth.json.tmp");
                JsonWriter w = new JsonWriter(new OutputStreamWriter(new FileOutputStream(tmp), "UTF-8"));
                w.setIndent("  ");
                try {
                    writeJson(w, root);
                } finally {
                    w.close();
                }
                if (!tmp.renameTo(f)) {
                    FileInputStream in = new FileInputStream(tmp);
                    FileOutputStream o2 = new FileOutputStream(f);
                    try {
                        byte[] buf = new byte[8192];
                        int n;
                        while ((n = in.read(buf)) > 0) o2.write(buf, 0, n);
                    } finally {
                        in.close();
                        o2.close();
                    }
                    tmp.delete();
                }
                return "ok";
            } catch (Throwable t) {
                return "error: " + t.getMessage();
            }
        }

        @JavascriptInterface
        public String listSessions() {
            try {
                File dir = new File(getFilesDir(), "home/.pi/chat-sessions");
                File[] files = dir.listFiles();
                if (files == null) return "[]";
                Arrays.sort(files, new Comparator<File>() {
                    @Override
                    public int compare(File a, File b) {
                        return Long.compare(b.lastModified(), a.lastModified());
                    }
                });
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginArray();
                int n = 0;
                for (File f : files) {
                    if (f == null || !f.isFile() || !f.getName().endsWith(".jsonl")) continue;
                    if (n++ >= 100) break;
                    String label = "";
                    try {
                        FileInputStream in = new FileInputStream(f);
                        byte[] buf = new byte[8192];
                        int len = in.read(buf);
                        in.close();
                        if (len > 0) {
                            String head = new String(buf, 0, len, "UTF-8");
                            int keyAt = head.indexOf("\"sessionName\"");
                            if (keyAt >= 0) {
                                int q1 = head.indexOf('"', keyAt + 13);
                                int q2 = q1 >= 0 ? head.indexOf('"', q1 + 1) : -1;
                                if (q2 > q1 + 1) {
                                    label = head.substring(q1 + 1, Math.min(q2, q1 + 81));
                                }
                            }
                        }
                    } catch (Throwable ignored) {
                    }
                    String custom = getSharedPreferences("pi_session_names", MODE_PRIVATE)
                            .getString(f.getAbsolutePath(), "");
                    if (custom != null && custom.length() > 0) label = custom;
                    if (label.length() == 0) {
                        java.text.SimpleDateFormat fmt = new java.text.SimpleDateFormat("MM-dd HH:mm");
                        label = fmt.format(new java.util.Date(f.lastModified()));
                    }
                    w.beginObject();
                    w.name("path").value(f.getAbsolutePath());
                    w.name("name").value(label);
                    w.name("time").value(f.lastModified());
                    w.name("size").value(f.length());
                    w.endObject();
                }
                w.endArray();
                w.close();
                return sw.toString();
            } catch (Throwable t) {
                return "[]";
            }
        }

        @JavascriptInterface
        public String renameSession(final String path, final String name) {
            try {
                File f = new File(path == null ? "" : path);
                if (!f.isFile() || !f.getName().endsWith(".jsonl")) return "{\"ok\":false,\"error\":\"会话不存在\"}";
                SharedPreferences.Editor ed = getSharedPreferences("pi_session_names", MODE_PRIVATE).edit();
                if (name == null || name.trim().length() == 0) ed.remove(f.getAbsolutePath());
                else ed.putString(f.getAbsolutePath(), name.trim());
                ed.apply();
                return "{\"ok\":true}";
            } catch (Throwable t) {
                return "{\"ok\":false,\"error\":\"重命名失败\"}";
            }
        }

        @JavascriptInterface
        public String shareSession(final String path) {
            try {
                File f = new File(path == null ? "" : path);
                File root = new File(getFilesDir(), "home/.pi/chat-sessions");
                String rp = root.getCanonicalPath(), fp = f.getCanonicalPath();
                if (!fp.startsWith(rp + File.separator) || !f.isFile()) return "{\"ok\":false,\"error\":\"会话不存在\"}";
                int limit = (int) Math.min(f.length(), 1024 * 1024);
                byte[] data = new byte[limit];
                FileInputStream in = new FileInputStream(f);
                int off = 0;
                try {
                    while (off < limit) {
                        int n = in.read(data, off, limit - off);
                        if (n <= 0) break;
                        off += n;
                    }
                } finally {
                    in.close();
                }
                String text = "Pi 会话 " + f.getName() + "\n\n" + new String(data, 0, off, "UTF-8");
                final String shareText = text;
                runOnUiThread(new Runnable() {
                    @Override public void run() {
                        try {
                            Intent i = new Intent(Intent.ACTION_SEND);
                            i.setType("text/plain");
                            i.putExtra(Intent.EXTRA_SUBJECT, "Pi 会话");
                            i.putExtra(Intent.EXTRA_TEXT, shareText);
                            startActivity(Intent.createChooser(i, "分享会话"));
                        } catch (Throwable ignored) {
                        }
                    }
                });
                return "{\"ok\":true}";
            } catch (Throwable t) {
                return "{\"ok\":false,\"error\":\"分享失败\"}";
            }
        }

        @JavascriptInterface
        public String deleteSession(final String path) {
            try {
                File f = new File(path == null ? "" : path);
                File root = new File(getFilesDir(), "home/.pi/chat-sessions");
                String rp = root.getCanonicalPath();
                String fp = f.getCanonicalPath();
                if (!fp.startsWith(rp + File.separator) || !f.getName().endsWith(".jsonl")) {
                    return "{\"ok\":false,\"error\":\"路径不在会话目录里\"}";
                }
                if (!f.delete()) return "{\"ok\":false,\"error\":\"删除失败\"}";
                getSharedPreferences("pi_session_names", MODE_PRIVATE).edit().remove(f.getAbsolutePath()).apply();
                return "{\"ok\":true}";
            } catch (Throwable t) {
                return "{\"ok\":false,\"error\":\"删除失败\"}";
            }
        }

        private File workspaceRoot() {
            File base = new File(getFilesDir(), "home/workspace");
            if (!base.isDirectory()) base.mkdirs();
            String rel = getSharedPreferences("pi_project", MODE_PRIVATE).getString("path", "");
            try {
                File f = new File(base, rel == null ? "" : rel);
                String bp = base.getCanonicalPath(), fp = f.getCanonicalPath();
                if ((fp.equals(bp) || fp.startsWith(bp + File.separator)) && (f.isDirectory() || f.mkdirs())) return f;
            } catch (Throwable ignored) {
            }
            return base;
        }

        private File safeWorkspaceFile(String rel) {
            try {
                File root = workspaceRoot();
                File f = new File(root, rel == null ? "" : rel);
                String rp = root.getCanonicalPath();
                String fp = f.getCanonicalPath();
                if (!fp.equals(rp) && !fp.startsWith(rp + File.separator)) return null;
                return f;
            } catch (Throwable t) {
                return null;
            }
        }

        @JavascriptInterface
        public String listFiles(final String rel) {
            try {
                File dir = safeWorkspaceFile(rel);
                if (dir == null || !dir.isDirectory()) return "[]";
                File[] files = dir.listFiles();
                if (files == null) return "[]";
                Arrays.sort(files, new Comparator<File>() {
                    @Override
                    public int compare(File a, File b) {
                        if (a.isDirectory() != b.isDirectory()) return a.isDirectory() ? -1 : 1;
                        return a.getName().compareToIgnoreCase(b.getName());
                    }
                });
                String base = rel == null ? "" : rel;
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginArray();
                int n = 0;
                for (File f : files) {
                    if (n++ >= 500) break;
                    String name = f.getName();
                    String path = base.length() == 0 ? name : base + "/" + name;
                    w.beginObject();
                    w.name("name").value(name);
                    w.name("path").value(path);
                    w.name("dir").value(f.isDirectory());
                    w.name("size").value(f.isDirectory() ? 0 : f.length());
                    w.name("time").value(f.lastModified());
                    w.endObject();
                }
                w.endArray();
                w.close();
                return sw.toString();
            } catch (Throwable t) {
                return "[]";
            }
        }

        @JavascriptInterface
        public String readFile(final String rel) {
            try {
                File f = safeWorkspaceFile(rel);
                if (f == null || !f.isFile()) return fileError("文件不存在");
                long size = f.length();
                String name = f.getName();
                String lower = name.toLowerCase(java.util.Locale.US);
                boolean image = lower.endsWith(".png") || lower.endsWith(".jpg") || lower.endsWith(".jpeg")
                        || lower.endsWith(".gif") || lower.endsWith(".webp") || lower.endsWith(".bmp")
                        || lower.endsWith(".svg") || lower.endsWith(".ico");
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginObject();
                w.name("ok").value(true);
                w.name("path").value(rel == null ? "" : rel);
                w.name("name").value(name);
                w.name("size").value(size);
                if (image) {
                    if (size > 12L * 1024 * 1024) {
                        w.endObject(); w.close(); return fileError("图片太大（超过 12 MB）");
                    }
                    byte[] data = new byte[(int) size];
                    FileInputStream in = new FileInputStream(f);
                    int off = 0;
                    try {
                        while (off < data.length) {
                            int n = in.read(data, off, data.length - off);
                            if (n <= 0) break;
                            off += n;
                        }
                    } finally {
                        in.close();
                    }
                    String mime = lower.endsWith(".png") ? "image/png"
                            : lower.endsWith(".gif") ? "image/gif"
                            : lower.endsWith(".webp") ? "image/webp"
                            : lower.endsWith(".bmp") ? "image/bmp"
                            : lower.endsWith(".svg") ? "image/svg+xml"
                            : lower.endsWith(".ico") ? "image/x-icon" : "image/jpeg";
                    w.name("type").value("image");
                    w.name("mime").value(mime);
                    w.name("data").value(Base64.encodeToString(data, Base64.NO_WRAP));
                } else {
                    int limit = (int) Math.min(size, 1024 * 1024);
                    byte[] data = new byte[limit];
                    FileInputStream in = new FileInputStream(f);
                    int off = 0;
                    try {
                        while (off < limit) {
                            int n = in.read(data, off, limit - off);
                            if (n <= 0) break;
                            off += n;
                        }
                    } finally {
                        in.close();
                    }
                    w.name("type").value("text");
                    w.name("truncated").value(size > limit);
                    w.name("content").value(new String(data, 0, off, "UTF-8"));
                }
                w.endObject();
                w.close();
                return sw.toString();
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        @JavascriptInterface
        public String mkdir(final String rel) {
            try {
                File f = safeWorkspaceFile(rel);
                if (f == null) return fileError("路径不在工作区里");
                if (f.isDirectory()) return "{\"ok\":true}";
                if (!f.mkdirs()) return fileError("无法创建文件夹");
                return "{\"ok\":true}";
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        @JavascriptInterface
        public String saveFile(final String rel, final String text) {
            try {
                File f = safeWorkspaceFile(rel);
                if (f == null) return fileError("路径不在工作区里");
                if (text != null && text.length() > 5 * 1024 * 1024) return fileError("文件太大（超过 5 MB）");
                File parent = f.getParentFile();
                if (parent != null && !parent.isDirectory() && !parent.mkdirs()) return fileError("无法创建目录");
                File tmp = new File(f.getAbsolutePath() + ".tmp");
                FileOutputStream out = new FileOutputStream(tmp);
                try {
                    out.write((text == null ? "" : text).getBytes("UTF-8"));
                } finally {
                    out.close();
                }
                if (!tmp.renameTo(f)) {
                    FileInputStream in = new FileInputStream(tmp);
                    FileOutputStream o2 = new FileOutputStream(f);
                    try {
                        byte[] buf = new byte[8192];
                        int n;
                        while ((n = in.read(buf)) > 0) o2.write(buf, 0, n);
                    } finally {
                        in.close();
                        o2.close();
                    }
                    tmp.delete();
                }
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginObject();
                w.name("ok").value(true);
                w.name("size").value(f.length());
                w.endObject();
                w.close();
                return sw.toString();
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        private String fileError(String msg) {
            try {
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginObject();
                w.name("ok").value(false);
                w.name("error").value(msg == null ? "读取失败" : msg);
                w.endObject();
                w.close();
                return sw.toString();
            } catch (Throwable t) {
                return "{\"ok\":false,\"error\":\"读取失败\"}";
            }
        }

        @JavascriptInterface
        public String saveCustomProvider(final String id, final String name, final String baseUrl,
                                         final String api, final String key, final String modelsCsv,
                                         final int contextWindow) {
            if (id == null || !id.matches("[a-z0-9][a-z0-9-]{0,40}")) {
                return "error: 标识只能用 a-z、0-9 和 -";
            }
            if (baseUrl == null || !(baseUrl.startsWith("http://") || baseUrl.startsWith("https://"))) {
                return "error: 接口地址要以 http:// 或 https:// 开头";
            }
            if (!("openai-completions".equals(api) || "anthropic-messages".equals(api)
                    || "openai-responses".equals(api))) {
                return "error: 不支持的协议";
            }
            java.util.List<String> mids = new ArrayList<String>();
            if (modelsCsv != null) {
                for (String s : modelsCsv.split("[,\\n]")) {
                    s = s.trim();
                    if (s.length() > 0 && !mids.contains(s)) mids.add(s);
                    if (mids.size() >= 50) break;
                }
            }
            if (mids.isEmpty()) return "error: 至少填一个模型 ID";
            try {
                File dir = new File(getFilesDir(), "home/.pi/agent");
                if (!dir.isDirectory() && !dir.mkdirs()) return "error: 无法创建配置目录";
                File f = new File(dir, "models.json");
                Map<String, Object> root = new LinkedHashMap<String, Object>();
                if (f.isFile() && f.length() > 0) {
                    JsonReader r = new JsonReader(new InputStreamReader(new FileInputStream(f), "UTF-8"));
                    Object parsed;
                    try {
                        parsed = readJson(r);
                    } finally {
                        r.close();
                    }
                    if (parsed instanceof Map) {
                        //noinspection unchecked
                        root = (Map<String, Object>) parsed;
                    }
                }
                if (!root.containsKey("$schema")) {
                    root.put("$schema", "https://pi.dev/schemas/models.schema.json");
                }
                Object pobj = root.get("providers");
                Map<String, Object> providers;
                if (pobj instanceof Map) {
                    //noinspection unchecked
                    providers = (Map<String, Object>) pobj;
                } else {
                    providers = new LinkedHashMap<String, Object>();
                    root.put("providers", providers);
                }
                Map<String, Object> prov = new LinkedHashMap<String, Object>();
                if (name != null && name.trim().length() > 0) prov.put("name", name.trim());
                prov.put("baseUrl", baseUrl.trim());
                prov.put("api", api);
                prov.put("authHeader", api.startsWith("openai"));
                String k = key == null ? "" : key.trim();
                prov.put("apiKey", k.length() > 0 ? k : "local");
                java.util.List<Object> models = new ArrayList<Object>();
                for (String mid : mids) {
                    Map<String, Object> m = new LinkedHashMap<String, Object>();
                    m.put("id", mid);
                    m.put("name", mid);
                    if (contextWindow > 0) m.put("contextWindow", contextWindow);
                    models.add(m);
                }
                prov.put("models", models);
                providers.put(id, prov);

                File tmp = new File(dir, "models.json.tmp");
                JsonWriter w = new JsonWriter(new OutputStreamWriter(new FileOutputStream(tmp), "UTF-8"));
                w.setIndent("  ");
                try {
                    writeJson(w, root);
                } finally {
                    w.close();
                }
                if (!tmp.renameTo(f)) {
                    FileInputStream in = new FileInputStream(tmp);
                    FileOutputStream o2 = new FileOutputStream(f);
                    try {
                        byte[] buf = new byte[8192];
                        int n;
                        while ((n = in.read(buf)) > 0) o2.write(buf, 0, n);
                    } finally {
                        in.close();
                        o2.close();
                    }
                    tmp.delete();
                }
                return "ok";
            } catch (Throwable t) {
                return "error: " + t.getMessage();
            }
        }

        @JavascriptInterface
        public void openOAuth(final String url) {
            if (url == null) return;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        Intent i = new Intent(MainActivity.this, OAuthActivity.class);
                        i.putExtra("url", url);
                        startActivity(i);
                    } catch (Throwable t) {
                        toast("无法打开登录页");
                    }
                }
            });
        }

        @JavascriptInterface
        public void startRpc() {
            wantRpc = true;
            wantTty = false;
            PiService s = service;
            if (s != null) s.startRpc();
            d("startRpc");
        }

        @JavascriptInterface
        public void restartRpc() {
            wantRpc = true;
            wantTty = false;
            PiService s = service;
            if (s != null) s.restartRpc();
            d("restartRpc");
        }

        @JavascriptInterface
        public void startTty(final int cols, final int rows) {
            wantRpc = false;
            wantTty = true;
            pendingCols = clampCols(cols);
            pendingRows = clampRows(rows);
            PiService s = service;
            if (s != null) s.ensureStarted(pendingCols, pendingRows);
            d("startTty " + pendingCols + "x" + pendingRows);
        }

        @JavascriptInterface
        public void startVoice() {
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                runOnUiThread(new Runnable() { @Override public void run() {
                    requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_AUDIO);
                }});
                return;
            }
            startVoiceRecognition();
        }

        @JavascriptInterface
        public void stopVoice() {
            voiceWanted = false;
            runOnUiThread(new Runnable() { @Override public void run() {
                try { if (recognizer != null) recognizer.stopListening(); } catch (Throwable ignored) {}
            }});
        }

        @JavascriptInterface
        public void takePhoto() {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    try {
                        Intent i = new Intent("android.media.action.IMAGE_CAPTURE");
                        startActivityForResult(i, REQ_CAMERA);
                    } catch (Throwable t) {
                        toast("打不开相机：" + t.getMessage());
                    }
                }
            });
        }

        @JavascriptInterface
        public String getPiSettings() {
            android.content.SharedPreferences p = getSharedPreferences("pi_settings", MODE_PRIVATE);
            try {
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginObject();
                for (String k : new String[]{"approve_tools", "approve_bash", "approve_edit", "approve_write",
                        "tool_bash", "tool_read", "tool_edit", "tool_write", "skills", "mcp", "extensions"}) {
                    w.name(k).value(p.getBoolean(k, true));
                }
                w.name("think_default").value(p.getString("think_default", ""));
                w.endObject(); w.close();
                return sw.toString();
            } catch (Throwable t) {
                return "{}";
            }
        }

        @JavascriptInterface
        public void setPiPref(final String key, final String value) {
            android.content.SharedPreferences.Editor e = getSharedPreferences("pi_settings", MODE_PRIVATE).edit();
            if ("think_default".equals(key)) {
                String v = value == null ? "" : value.trim();
                if (v.length() == 0 || "off".equals(v) || "minimal".equals(v) || "low".equals(v) || "medium".equals(v) || "high".equals(v)) e.putString(key, v);
            } else if (key != null && key.matches("(approve|tool)_(tools|bash|edit|write|read)|skills|mcp|extensions")) {
                e.putBoolean(key, "1".equals(value) || "true".equalsIgnoreCase(value));
            }
            e.apply();
        }

        @JavascriptInterface
        public boolean getApproveTools() {
            return getSharedPreferences("pi_settings", MODE_PRIVATE).getBoolean("approve_tools", true);
        }

        @JavascriptInterface
        public void setSchedules(final String json) {
            try {
                File dir = new File(getFilesDir(), "home");
                if (!dir.isDirectory()) dir.mkdirs();
                File f = new File(dir, "pi-schedules.json");
                FileOutputStream out = new FileOutputStream(f);
                try { out.write((json == null ? "[]" : json).getBytes("UTF-8")); } finally { out.close(); }
                ScheduleReceiver.rescheduleAll(MainActivity.this);
            } catch (Throwable t) {
                Log.e("PiDesktop", "setSchedules failed", t);
            }
        }

        @JavascriptInterface
        public void setApproveTools(final boolean on) {
            getSharedPreferences("pi_settings", MODE_PRIVATE).edit().putBoolean("approve_tools", on).apply();
        }

        @JavascriptInterface
        public void setThemeChrome(final boolean light) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    int bg = light ? Color.rgb(246, 243, 235) : Color.rgb(31, 30, 29);
                    int fg = light ? Color.rgb(43, 41, 38) : Color.rgb(236, 233, 225);
                    try {
                        getWindow().setStatusBarColor(bg);
                        getWindow().setNavigationBarColor(bg);
                        if (web != null) web.setBackgroundColor(bg);
                        int flags = getWindow().getDecorView().getSystemUiVisibility();
                        if (light) flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                        else flags &= ~(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
                        getWindow().getDecorView().setSystemUiVisibility(flags);
                    } catch (Throwable ignored) {
                    }
                }
            });
        }

        @JavascriptInterface
        public void startShell(final int cols, final int rows) {
            wantRpc = false;
            wantTty = true;
            pendingCols = clampCols(cols);
            pendingRows = clampRows(rows);
            PiService s = service;
            if (s != null) s.startShell(pendingCols, pendingRows);
            d("startShell " + pendingCols + "x" + pendingRows);
        }

        @JavascriptInterface
        public void rpcSend(final String json) {
            PiService s = service;
            if (s != null && json != null) s.rpcSend(json);
        }

        @JavascriptInterface
        public void stopRpc() {
            wantRpc = false;
            PiService s = service;
            if (s != null) s.stopRpc();
        }

        @JavascriptInterface
        public String listRecentFiles() {
            try {
                File root = workspaceRoot();
                final java.util.List<File> all = new ArrayList<File>();
                walkFiles(root, all, 0);
                java.util.Collections.sort(all, new Comparator<File>() {
                    @Override public int compare(File a, File b) { return Long.compare(b.lastModified(), a.lastModified()); }
                });
                String rootPath = root.getCanonicalPath();
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginArray();
                int n = 0;
                for (File f : all) {
                    if (n++ >= 120) break;
                    String rel = f.getCanonicalPath().substring(rootPath.length());
                    if (rel.startsWith("/")) rel = rel.substring(1);
                    w.beginObject();
                    w.name("name").value(f.getName());
                    w.name("path").value(rel);
                    w.name("size").value(f.length());
                    w.name("time").value(f.lastModified());
                    w.endObject();
                }
                w.endArray(); w.close();
                return sw.toString();
            } catch (Throwable t) {
                return "[]";
            }
        }

        private void walkFiles(File dir, java.util.List<File> out, int depth) {
            if (depth > 4 || out.size() > 1200) return;
            File[] fs = dir.listFiles();
            if (fs == null) return;
            for (File f : fs) {
                if (f == null || f.getName().startsWith(".")) continue;
                if (f.isDirectory()) walkFiles(f, out, depth + 1);
                else if (f.isFile() && f.length() <= 50 * 1024 * 1024) out.add(f);
            }
        }

        @JavascriptInterface
        public String searchSessions(final String query) {
            try {
                String q = query == null ? "" : query.trim().toLowerCase(Locale.ROOT);
                if (q.length() < 2) return "[]";
                File dir = new File(getFilesDir(), "home/.pi/chat-sessions");
                File[] files = dir.listFiles();
                if (files == null) return "[]";
                Arrays.sort(files, new Comparator<File>() {
                    @Override public int compare(File a, File b) { return Long.compare(b.lastModified(), a.lastModified()); }
                });
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginArray();
                int hits = 0;
                for (File f : files) {
                    if (hits >= 40) break;
                    if (f == null || !f.isFile() || !f.getName().endsWith(".jsonl")) continue;
                    java.io.BufferedReader r = new java.io.BufferedReader(new java.io.InputStreamReader(new FileInputStream(f), "UTF-8"));
                    String line;
                    int lines = 0;
                    try {
                        while ((line = r.readLine()) != null && lines++ < 20000 && hits < 40) {
                            String low = line.toLowerCase(Locale.ROOT);
                            int at = low.indexOf(q);
                            if (at < 0) continue;
                            int a = Math.max(0, at - 70), b = Math.min(line.length(), at + q.length() + 120);
                            String snippet = line.substring(a, b).replace("\\n", " ").replace("\\t", " ");
                            w.beginObject();
                            w.name("path").value(f.getAbsolutePath());
                            w.name("name").value(new java.text.SimpleDateFormat("MM-dd HH:mm").format(new java.util.Date(f.lastModified())));
                            w.name("snippet").value(snippet);
                            w.name("time").value(f.lastModified());
                            w.endObject();
                            hits++;
                        }
                    } finally { r.close(); }
                }
                w.endArray(); w.close();
                return sw.toString();
            } catch (Throwable t) {
                return "[]";
            }
        }

        @JavascriptInterface
        public String writePiSkill(final String id, final String content) {
            try {
                if (id == null || !id.matches("[a-z0-9-]{1,40}")) return fileError("技能名不允许");
                File dir = new File(getFilesDir(), "home/.pi/agent/skills/" + id);
                if (!dir.isDirectory() && !dir.mkdirs()) return fileError("无法创建技能目录");
                File f = new File(dir, "SKILL.md");
                FileOutputStream out = new FileOutputStream(f);
                try {
                    out.write((content == null ? "" : content).getBytes("UTF-8"));
                } finally {
                    out.close();
                }
                return "{\"ok\":true}";
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        @JavascriptInterface
        public String listPiExtensions() {
            try {
                File agent = new File(getFilesDir(), "home/.pi/agent");
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginObject();
                w.name("extensions"); writeNames(w, new File(agent, "extensions"));
                w.name("skills"); writeNames(w, new File(agent, "skills"));
                w.name("prompts"); writeNames(w, new File(agent, "prompts"));
                w.name("mcp"); w.beginArray();
                try {
                    File mf = new File(agent, "mcp.json");
                    if (mf.isFile()) {
                        JsonReader r = new JsonReader(new InputStreamReader(new FileInputStream(mf), "UTF-8"));
                        try {
                            Object root = readJson(r);
                            if (root instanceof Map) {
                                Object s = ((Map<?, ?>) root).get("mcpServers");
                                if (s instanceof Map) for (Object k : ((Map<?, ?>) s).keySet()) w.value(String.valueOf(k));
                            }
                        } finally { r.close(); }
                    }
                } catch (Throwable ignored) {}
                w.endArray();
                w.endObject(); w.close();
                return sw.toString();
            } catch (Throwable t) {
                return "{\"extensions\":[],\"skills\":[],\"prompts\":[],\"mcp\":[]}";
            }
        }

        private void writeNames(JsonWriter w, File dir) throws IOException {
            w.beginArray();
            File[] fs = dir.listFiles();
            if (fs != null) {
                Arrays.sort(fs, new Comparator<File>() {
                    @Override public int compare(File a, File b) { return a.getName().compareToIgnoreCase(b.getName()); }
                });
                for (File f : fs) {
                    if (f == null || f.getName().startsWith(".")) continue;
                    w.value(f.getName());
                }
            }
            w.endArray();
        }

        @JavascriptInterface
        public String importFile(final String name, final String b64) {
            try {
                if (b64 == null || b64.length() == 0) return fileError("空文件");
                byte[] data = Base64.decode(b64, Base64.NO_WRAP);
                if (data.length > 30 * 1024 * 1024) return fileError("文件太大（超过 30 MB）");
                File root = workspaceRoot();
                File dir = new File(root, ".pi-attachments");
                if (!dir.isDirectory() && !dir.mkdirs()) return fileError("无法创建附件目录");
                String safe = name == null ? "file" : name.replaceAll("[^A-Za-z0-9._-]", "_");
                if (safe.length() == 0 || safe.length() > 80) safe = "file";
                String fn = System.currentTimeMillis() + "-" + safe;
                File f = new File(dir, fn);
                FileOutputStream out = new FileOutputStream(f);
                try {
                    out.write(data);
                } finally {
                    out.close();
                }
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginObject();
                w.name("ok").value(true);
                w.name("path").value(".pi-attachments/" + fn);
                w.endObject(); w.close();
                return sw.toString();
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        @JavascriptInterface
        public String addBookmark(final String role, final String text, final String session) {
            try {
                if (text == null || text.trim().length() == 0) return fileError("内容为空");
                File dir = new File(getFilesDir(), "home");
                if (!dir.isDirectory()) dir.mkdirs();
                File f = new File(dir, "pi-bookmarks.jsonl");
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginObject();
                w.name("id").value(String.valueOf(System.currentTimeMillis()));
                w.name("role").value(role == null ? "note" : role);
                w.name("text").value(text.length() > 8000 ? text.substring(0, 8000) : text);
                w.name("session").value(session == null ? "" : session);
                w.name("time").value(System.currentTimeMillis());
                w.endObject(); w.close();
                FileOutputStream out = new FileOutputStream(f, true);
                try {
                    out.write((sw.toString() + "\n").getBytes("UTF-8"));
                } finally {
                    out.close();
                }
                return "{\"ok\":true}";
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        @JavascriptInterface
        public String listBookmarks() {
            try {
                File f = new File(getFilesDir(), "home/pi-bookmarks.jsonl");
                if (!f.isFile()) return "[]";
                java.io.BufferedReader r = new java.io.BufferedReader(new java.io.InputStreamReader(new FileInputStream(f), "UTF-8"));
                StringBuilder sb = new StringBuilder("[");
                String line;
                int n = 0;
                try {
                    while ((line = r.readLine()) != null && n < 300) {
                        line = line.trim();
                        if (!line.startsWith("{")) continue;
                        if (n++ > 0) sb.append(',');
                        sb.append(line);
                    }
                } finally {
                    r.close();
                }
                sb.append(']');
                return sb.toString();
            } catch (Throwable t) {
                return "[]";
            }
        }

        @JavascriptInterface
        public String deleteBookmark(final String id) {
            try {
                File f = new File(getFilesDir(), "home/pi-bookmarks.jsonl");
                if (!f.isFile()) return "{\"ok\":true}";
                java.io.BufferedReader r = new java.io.BufferedReader(new java.io.InputStreamReader(new FileInputStream(f), "UTF-8"));
                StringBuilder sb = new StringBuilder();
                String line;
                String needle = "\"id\":\"" + (id == null ? "" : id.replace("\"", "")) + "\"";
                try {
                    while ((line = r.readLine()) != null) {
                        if (line.contains(needle)) continue;
                        sb.append(line).append('\n');
                    }
                } finally {
                    r.close();
                }
                FileOutputStream out = new FileOutputStream(f);
                try {
                    out.write(sb.toString().getBytes("UTF-8"));
                } finally {
                    out.close();
                }
                return "{\"ok\":true}";
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        @JavascriptInterface
        public String readPiConfig(final String name) {
            try {
                File f = piConfigFile(name);
                if (f == null) return fileError("配置名不允许");
                if (!f.isFile()) {
                    String def = "mcp.json".equals(name) ? "{\n  \"mcpServers\": {}\n}\n" : "";
                    return "{\"ok\":true,\"content\":" + quote(def) + "}";
                }
                int limit = (int) Math.min(f.length(), 512 * 1024);
                byte[] data = new byte[limit];
                FileInputStream in = new FileInputStream(f);
                int off = 0;
                try {
                    while (off < limit) {
                        int n = in.read(data, off, limit - off);
                        if (n <= 0) break;
                        off += n;
                    }
                } finally {
                    in.close();
                }
                return "{\"ok\":true,\"content\":" + quote(new String(data, 0, off, "UTF-8")) + "}";
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        @JavascriptInterface
        public String savePiConfig(final String name, final String content) {
            try {
                File f = piConfigFile(name);
                if (f == null) return fileError("配置名不允许");
                File dir = f.getParentFile();
                if (dir != null && !dir.isDirectory() && !dir.mkdirs()) return fileError("无法创建配置目录");
                File tmp = new File(f.getAbsolutePath() + ".tmp");
                FileOutputStream out = new FileOutputStream(tmp);
                try {
                    out.write((content == null ? "" : content).getBytes("UTF-8"));
                } finally {
                    out.close();
                }
                if (!tmp.renameTo(f)) {
                    FileInputStream in = new FileInputStream(tmp);
                    FileOutputStream o2 = new FileOutputStream(f);
                    try {
                        byte[] buf = new byte[8192];
                        int n;
                        while ((n = in.read(buf)) > 0) o2.write(buf, 0, n);
                    } finally {
                        in.close();
                        o2.close();
                    }
                    tmp.delete();
                }
                return "{\"ok\":true}";
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        private File piConfigFile(String name) {
            if (name == null || !name.matches("[A-Za-z0-9._-]{1,60}")) return null;
            return new File(new File(getFilesDir(), "home/.pi/agent"), name);
        }

        @JavascriptInterface
        public String workspacePath() {
            java.io.File base = new java.io.File(getFilesDir(), "home/workspace");
            String rel = getSharedPreferences("pi_project", MODE_PRIVATE).getString("path", "");
            try {
                java.io.File f = new java.io.File(base, rel == null ? "" : rel);
                String bp = base.getCanonicalPath(), fp = f.getCanonicalPath();
                if (fp.equals(bp) || fp.startsWith(bp + java.io.File.separator)) return f.getAbsolutePath();
            } catch (Throwable ignored) {
            }
            return base.getAbsolutePath();
        }

        @JavascriptInterface
        public String listProjects() {
            try {
                java.io.File base = new java.io.File(getFilesDir(), "home/workspace");
                base.mkdirs();
                String cur = getSharedPreferences("pi_project", MODE_PRIVATE).getString("path", "");
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginArray();
                w.beginObject(); w.name("name").value("工作区根目录"); w.name("path").value(""); w.name("current").value(cur == null || cur.length() == 0); w.endObject();
                java.io.File[] fs = base.listFiles();
                if (fs != null) {
                    Arrays.sort(fs, new Comparator<java.io.File>() {
                        @Override public int compare(java.io.File a, java.io.File b) { return a.getName().compareToIgnoreCase(b.getName()); }
                    });
                    for (java.io.File f : fs) {
                        if (f == null || !f.isDirectory() || f.getName().startsWith(".")) continue;
                        w.beginObject(); w.name("name").value(f.getName()); w.name("path").value(f.getName()); w.name("current").value(f.getName().equals(cur)); w.endObject();
                    }
                }
                w.endArray(); w.close();
                return sw.toString();
            } catch (Throwable t) {
                return "[]";
            }
        }

        @JavascriptInterface
        public String selectProject(final String rel) {
            try {
                java.io.File base = new java.io.File(getFilesDir(), "home/workspace");
                java.io.File f = new java.io.File(base, rel == null ? "" : rel);
                String bp = base.getCanonicalPath(), fp = f.getCanonicalPath();
                if (!fp.equals(bp) && !fp.startsWith(bp + java.io.File.separator)) return "{\"ok\":false,\"error\":\"路径不在工作区\"}";
                if (!f.isDirectory() && !f.mkdirs()) return "{\"ok\":false,\"error\":\"项目目录不存在\"}";
                getSharedPreferences("pi_project", MODE_PRIVATE).edit().putString("path", rel == null ? "" : rel).apply();
                return "{\"ok\":true}";
            } catch (Throwable t) {
                return "{\"ok\":false,\"error\":\"切换失败\"}";
            }
        }

        @JavascriptInterface
        public void send(final String b64) {
            PiService s = service;
            if (s != null && b64 != null) {
                try {
                    s.write(Base64.decode(b64, Base64.NO_WRAP));
                } catch (Throwable ignored) {
                }
            }
        }

        @JavascriptInterface
        public void resize(final int cols, final int rows) {
            pendingCols = clampCols(cols);
            pendingRows = clampRows(rows);
            PiService s = service;
            if (s != null) s.resize(pendingCols, pendingRows);
        }

        @JavascriptInterface
        public void action(final String a) {
            PiService s = service;
            if (s == null || a == null) return;
            if ("restart".equals(a)) {
                s.restart(pendingCols, pendingRows);
            } else if ("redraw".equals(a)) {
                s.resize(pendingCols, pendingRows);
            } else if ("focus".equals(a)) {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        if (web != null) {
                            web.requestFocus();
                            web.evaluateJavascript("window.piFocus && window.piFocus()", null);
                        }
                    }
                });
            }
        }

        @JavascriptInterface
        public void copyText(final String text) {
            try {
                ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                cm.setPrimaryClip(ClipData.newPlainText("Pi", text == null ? "" : text));
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        Toast.makeText(MainActivity.this, "已复制", Toast.LENGTH_SHORT).show();
                    }
                });
            } catch (Throwable t) {
                Log.w("PiDesktop", "copyText failed", t);
            }
        }

        @JavascriptInterface
        public void openUrl(final String url) {
            if (url == null) return;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(i);
                    } catch (Throwable t) {
                        Toast.makeText(MainActivity.this, "无法打开链接", Toast.LENGTH_SHORT).show();
                    }
                }
            });
        }

        @JavascriptInterface
        public void copyLog(final String text) {
            try {
                ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                cm.setPrimaryClip(ClipData.newPlainText("Pi log", text == null ? "" : text));
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        Toast.makeText(MainActivity.this, "日志已复制", Toast.LENGTH_SHORT).show();
                    }
                });
            } catch (Throwable t) {
                Log.w("PiDesktop", "copyLog failed", t);
            }
        }
    }
}