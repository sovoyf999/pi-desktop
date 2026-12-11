package dev.pidesktop;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.os.Binder;
import android.os.IBinder;
import android.os.ParcelFileDescriptor;
import android.util.Base64;
import android.util.Log;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.util.TimeZone;

public class PiService extends Service implements RuntimeInstaller.Progress {

    public interface Listener {
        void onOutput(String b64);

        void onBoot(String msg);

        void onState(String state, String detail);

        void onRpcLine(String b64);

        void onRpcLog(String line);

        void onRpcState(String state, String detail);

        void onAuthLine(String text);

        void onAuthState(String state, String detail);
    }

    public class LocalBinder extends Binder {
        public PiService getService() {
            return PiService.this;
        }
    }

    private static final String TAG = "PiDesktop";
    private static final String CHANNEL = "pi.session";
    private static final int NOTIF_ID = 101;

    private final IBinder binder = new LocalBinder();
    private final Object lock = new Object();
    private final Object runtimeLock = new Object();
    private volatile Listener listener;
    private Session session;
    private RpcSession rpc;
    private volatile boolean ttyShell;
    private AuthSession auth;
    private final java.util.ArrayDeque<String> pendingScheduled = new java.util.ArrayDeque<String>();
    private volatile boolean scheduledFlushRunning;
    private volatile boolean backgroundRun;
    public static volatile PiService CURRENT;

    @Override
    public void onCreate() {
        super.onCreate();
        CURRENT = this;
        createChannel();
        startForeground(NOTIF_ID, buildNotification("本地运行时准备中…"));
    }

    @Override
    public IBinder onBind(Intent intent) {
        return binder;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ScheduleReceiver.ACTION_RUN.equals(intent.getAction())) {
            String prompt = intent.getStringExtra("prompt");
            if (prompt != null && prompt.trim().length() > 0) {
                synchronized (pendingScheduled) { pendingScheduled.add(prompt); }
                backgroundRun = true;
                startRpc();
            }
        }
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        synchronized (lock) {
            if (session != null) {
                session.close();
                session = null;
            }
            if (rpc != null) {
                rpc.close();
                rpc = null;
            }
            if (auth != null) {
                auth.close();
                auth = null;
            }
        }
        if (CURRENT == this) CURRENT = null;
        super.onDestroy();
    }

    public void setListener(Listener l) {
        listener = l;
        Session s;
        RpcSession r;
        AuthSession a;
        synchronized (lock) {
            s = session;
            r = rpc;
            a = auth;
        }
        if (s != null) s.setListener(l);
        if (r != null) r.setListener(l);
        if (a != null) a.setListener(l);
    }

    public void ensureStarted(int cols, int rows) {
        ttyShell = false;
        cols = clampCols(cols);
        rows = clampRows(rows);
        stopAuthSession();
        RpcSession oldRpc;
        synchronized (lock) {
            oldRpc = rpc;
            rpc = null;
        }
        if (oldRpc != null) {
            oldRpc.close();
            oldRpc.join(1500);
        }
        Session s;
        synchronized (lock) {
            s = session;
            if (s == null) {
                try {
                    startForeground(NOTIF_ID, buildNotification("Pi 终端正在启动…"));
                } catch (Throwable ignored) {
                }
                s = new Session(cols, rows, listener);
                session = s;
                s.start();
                return;
            }
        }
        s.attach(listener);
        s.resize(cols, rows);
    }

    public void startShell(int cols, int rows) {
        ttyShell = true;
        cols = clampCols(cols);
        rows = clampRows(rows);
        stopAuthSession();
        RpcSession oldRpc;
        Session old;
        synchronized (lock) {
            oldRpc = rpc;
            rpc = null;
            old = session;
            session = null;
        }
        if (oldRpc != null) { oldRpc.close(); oldRpc.join(1000); }
        if (old != null) { old.close(); old.join(1500); }
        try {
            startForeground(NOTIF_ID, buildNotification("Shell 正在启动…"));
        } catch (Throwable ignored) { }
        synchronized (lock) {
            session = new Session(cols, rows, listener, true);
            session.start();
        }
    }

    public void restart(int cols, int rows) {
        cols = clampCols(cols);
        rows = clampRows(rows);
        try {
            startForeground(NOTIF_ID, buildNotification("Pi 正在重启…"));
        } catch (Throwable ignored) {
        }
        Session old = null;
        synchronized (lock) {
            if (session != null) {
                old = session;
                session = null;
            }
        }
        if (old != null) {
            old.close();
            old.join(2500);
        }
        synchronized (lock) {
            if (session == null) {
                session = new Session(cols, rows, listener, ttyShell);
                session.start();
            } else {
                session.attach(listener);
                session.resize(cols, rows);
            }
        }
    }

    public void write(byte[] data) {
        Session s;
        synchronized (lock) {
            s = session;
        }
        if (s != null) s.write(data);
    }

    public void resize(int cols, int rows) {
        cols = clampCols(cols);
        rows = clampRows(rows);
        Session s;
        synchronized (lock) {
            s = session;
        }
        if (s != null) s.resize(cols, rows);
    }

    public void wake() {
        Session s;
        synchronized (lock) {
            s = session;
        }
        if (s != null) s.winch();
    }

    public void startRpc() {
        startRpcInternal(false);
    }

    public void restartRpc() {
        startRpcInternal(true);
    }

    private void startRpcInternal(boolean force) {
        if (!force) {
            AuthSession a;
            synchronized (lock) {
                a = auth;
            }
            if (a != null) {
                Listener l = listener;
                if (l != null) l.onAuthState("running", "");
                return;
            }
            RpcSession existing;
            synchronized (lock) {
                existing = rpc;
            }
            if (existing != null) {
                existing.setListener(listener);
                Listener l = listener;
                if (l != null) l.onRpcState("running", "");
                flushScheduled();
                return;
            }
        }
        stopAuthSession();
        try {
            startForeground(NOTIF_ID, buildNotification("Pi 聊天正在启动…"));
        } catch (Throwable ignored) {
        }
        Session oldTty;
        RpcSession oldRpc;
        synchronized (lock) {
            oldTty = session;
            session = null;
            oldRpc = rpc;
            rpc = null;
        }
        if (oldTty != null) {
            oldTty.close();
            oldTty.join(2500);
        }
        if (oldRpc != null) {
            oldRpc.close();
            oldRpc.join(1500);
        }
        synchronized (lock) {
            rpc = new RpcSession(listener);
            rpc.start();
        }
    }

    public void stopRpc() {
        RpcSession r;
        synchronized (lock) {
            r = rpc;
            rpc = null;
        }
        if (r != null) {
            r.close();
            r.join(1500);
        }
    }

    public void rpcSend(String json) {
        RpcSession r;
        synchronized (lock) {
            r = rpc;
        }
        if (r != null) r.send(json);
    }

    public void startOAuth(String provider) {
        if (provider == null || !provider.matches("[a-z0-9-]+")) {
            postAuthState("error", "无效的 provider: " + provider);
            return;
        }
        stopAuthSession();
        RpcSession oldRpc;
        Session oldTty;
        synchronized (lock) {
            oldRpc = rpc;
            rpc = null;
            oldTty = session;
            session = null;
        }
        if (oldRpc != null) {
            oldRpc.close();
            oldRpc.join(1200);
        }
        if (oldTty != null) {
            oldTty.close();
            oldTty.join(1200);
        }
        try {
            startForeground(NOTIF_ID, buildNotification("Pi 正在登录…"));
        } catch (Throwable ignored) {
        }
        synchronized (lock) {
            auth = new AuthSession(provider, listener);
            auth.start();
        }
    }

    public void authInput(String text) {
        AuthSession a;
        synchronized (lock) {
            a = auth;
        }
        if (a != null) a.write(text == null ? "" : text);
    }

    public void authCancel() {
        stopAuthSession();
        postAuthState("cancelled", "");
    }

    public static void sendAuthInputStatic(String text) {
        PiService p = CURRENT;
        if (p != null) p.authInput(text);
    }

    private void stopAuthSession() {
        AuthSession a;
        synchronized (lock) {
            a = auth;
            auth = null;
        }
        if (a != null) {
            a.close();
            a.join(1200);
        }
    }

    private File ensureRuntime() throws IOException {
        synchronized (runtimeLock) {
            return RuntimeInstaller.install(this, this);
        }
    }

    private File workDir() {
        File home = new File(getFilesDir(), "home");
        File base = new File(home, "workspace");
        home.mkdirs();
        base.mkdirs();
        String rel = "";
        try {
            rel = getSharedPreferences("pi_project", MODE_PRIVATE).getString("path", "");
        } catch (Throwable ignored) {
        }
        try {
            File f = new File(base, rel == null ? "" : rel);
            String bp = base.getCanonicalPath();
            String fp = f.getCanonicalPath();
            if (fp.equals(bp) || fp.startsWith(bp + File.separator)) {
                if (f.isDirectory() || f.mkdirs()) return f;
            }
        } catch (Throwable ignored) {
        }
        return base;
    }

    private boolean pref(String key, boolean def) {
        try { return getSharedPreferences("pi_settings", MODE_PRIVATE).getBoolean(key, def); }
        catch (Throwable t) { return def; }
    }

    private String thinkDefault() {
        try { return getSharedPreferences("pi_settings", MODE_PRIVATE).getString("think_default", ""); }
        catch (Throwable t) { return ""; }
    }

    private void addPiFlags(java.util.List<String> cmd) {
        boolean b = pref("tool_bash", true), r = pref("tool_read", true),
                e = pref("tool_edit", true), w = pref("tool_write", true);
        if (!(b && r && e && w)) {
            java.util.List<String> keep = new java.util.ArrayList<String>();
            if (b) keep.add("bash");
            if (r) keep.add("read");
            if (e) keep.add("edit");
            if (w) keep.add("write");
            if (keep.isEmpty()) cmd.add("--no-tools");
            else { cmd.add("--tools"); cmd.add(joinComma(keep)); }
        }
        if (!pref("skills", true)) cmd.add("--no-skills");
        if (!pref("mcp", true)) cmd.add("--no-mcp");
        if (!pref("extensions", true)) cmd.add("--no-extensions");
        String th = thinkDefault();
        if ("off".equals(th) || "minimal".equals(th) || "low".equals(th) || "medium".equals(th) || "high".equals(th)) {
            cmd.add("--thinking");
            cmd.add(th);
        }
    }

    private static String joinComma(java.util.List<String> xs) {
        StringBuilder b = new StringBuilder();
        for (String x : xs) { if (b.length() > 0) b.append(','); b.append(x); }
        return b.toString();
    }

    private String[] buildEnv(File usr) {
        File home = new File(getFilesDir(), "home");
        File work = workDir();
        File tmp = new File(getFilesDir(), "tmp");
        home.mkdirs();
        tmp.mkdirs();
        File bin = new File(usr, "bin");
        File lib = new File(usr, "lib");
        File bash = new File(bin, "bash");
        String tz = TimeZone.getDefault().getID();
        return new String[]{
                "HOME=" + home.getAbsolutePath(),
                "TMPDIR=" + tmp.getAbsolutePath(),
                "PWD=" + work.getAbsolutePath(),
                "PATH=" + bin.getAbsolutePath() + ":/system/bin:/system/xbin",
                "LD_LIBRARY_PATH=" + lib.getAbsolutePath(),
                "SHELL=" + bash.getAbsolutePath(),
                "TERM=xterm-256color",
                "COLORTERM=truecolor",
                "LANG=en_US.UTF-8",
                "LC_ALL=en_US.UTF-8",
                "TZ=" + tz,
                "OPENSSL_CONF=" + new File(usr, "etc/tls/openssl.cnf").getAbsolutePath(),
                "SSL_CERT_FILE=" + new File(usr, "etc/tls/cert.pem").getAbsolutePath(),
                "SSL_CERT_DIR=" + new File(usr, "etc/tls/certs").getAbsolutePath(),
                "OPENSSL_MODULES=" + new File(usr, "lib/ossl-modules").getAbsolutePath(),
                "PI_APPROVE_TOOLS=" + (!backgroundRun && pref("approve_tools", true) ? "1" : "0"),
                "PI_APPROVE_BASH=" + (pref("approve_bash", true) ? "1" : "0"),
                "PI_APPROVE_EDIT=" + (pref("approve_edit", true) ? "1" : "0"),
                "PI_APPROVE_WRITE=" + (pref("approve_write", true) ? "1" : "0"),
                "GIT_EXEC_PATH=" + new File(usr, "libexec/git-core").getAbsolutePath(),
                "GIT_TEMPLATE_DIR=" + new File(usr, "share/git-core/templates").getAbsolutePath(),
                "ANDROID_ROOT=" + envOr("ANDROID_ROOT", "/system"),
                "ANDROID_DATA=" + envOr("ANDROID_DATA", "/data")
        };
    }

    @Override
    public void boot(String msg) {
        if (msg != null && msg.length() > 0) {
            Log.i(TAG, "boot: " + msg);
        }
        notifyText(msg);
        Listener l = listener;
        if (l != null) l.onBoot(msg);
    }

    private void postState(String state, String detail) {
        Listener l = listener;
        if (l != null) l.onState(state, detail);
        if ("running".equals(state)) {
            notifyText("Pi 正在运行");
        } else if ("exited".equals(state)) {
            notifyText("Pi 已停止");
        } else if ("error".equals(state)) {
            notifyText("Pi 启动失败");
        }
    }

    private void postOutput(byte[] data) {
        Listener l = listener;
        if (l != null) {
            l.onOutput(Base64.encodeToString(data, Base64.NO_WRAP));
        }
    }

    private void postRpcLine(String line) {
        if (backgroundRun && line != null && line.contains("\"type\":\"agent_settled\"")) {
            backgroundRun = false;
            new Thread(new Runnable() { @Override public void run() {
                try { Thread.sleep(300); } catch (InterruptedException ignored) {}
                stopRpc();
            }}, "pi-scheduled-stop").start();
        }
        Listener l = listener;
        if (l != null) {
            try {
                l.onRpcLine(Base64.encodeToString(line.getBytes("UTF-8"), Base64.NO_WRAP));
            } catch (Throwable ignored) {
            }
        }
    }

    private void postRpcLog(String line) {
        try {
            File dir = new File(getFilesDir(), "home");
            if (!dir.isDirectory()) dir.mkdirs();
            File f = new File(dir, "pi-rpc.log");
            if (f.length() > 2L * 1024 * 1024) f.delete();
            FileOutputStream out = new FileOutputStream(f, true);
            try {
                out.write((new java.text.SimpleDateFormat("MM-dd HH:mm:ss").format(new java.util.Date()) + " " + line + "\n").getBytes("UTF-8"));
            } finally {
                out.close();
            }
        } catch (Throwable ignored) {
        }
        Listener l = listener;
        if (l != null) l.onRpcLog(line);
    }

    private void postAuthLine(String text) {
        Listener l = listener;
        if (l != null && text != null && text.length() > 0) {
            l.onAuthLine(text);
        }
    }

    private void postAuthState(String state, String detail) {
        Listener l = listener;
        if (l != null) l.onAuthState(state, detail);
        if ("running".equals(state)) {
            notifyText("Pi 正在登录…");
        } else if ("success".equals(state)) {
            notifyText("登录成功");
        } else if ("error".equals(state)) {
            notifyText("登录失败");
        }
    }

    private static String stripAnsi(String s) {
        if (s == null) return "";
        s = s.replaceAll("\u001B\\][^\u0007]*\u0007", "");
        s = s.replaceAll("\u001B\\[[0-9;?]*[ -/]*[@-~]", "");
        s = s.replaceAll("\u001B[()][A-Za-z0-9]", "");
        s = s.replace("\r", "");
        return s;
    }

    private void postRpcState(String state, String detail) {
        Listener l = listener;
        if (l != null) l.onRpcState(state, detail);
        if ("running".equals(state)) {
            notifyText("Pi 聊天中");
            flushScheduled();
        } else if ("exited".equals(state)) {
            backgroundRun = false;
            notifyText("Pi 聊天已停止");
        } else if ("error".equals(state)) {
            backgroundRun = false;
            notifyText("Pi 聊天启动失败");
        }
    }

    private void flushScheduled() {
        synchronized (pendingScheduled) {
            if (pendingScheduled.isEmpty() || scheduledFlushRunning) return;
            scheduledFlushRunning = true;
        }
        new Thread(new Runnable() {
            @Override public void run() {
                try {
                    Thread.sleep(1800);
                    while (true) {
                        String prompt;
                        synchronized (pendingScheduled) {
                            prompt = pendingScheduled.poll();
                            if (prompt == null) break;
                        }
                        rpcSend("{\"type\":\"prompt\",\"message\":" + quoteJson(prompt) + "}");
                        Thread.sleep(400);
                    }
                } catch (Throwable ignored) {
                } finally {
                    scheduledFlushRunning = false;
                }
            }
        }, "pi-scheduled").start();
    }

    private static String quoteJson(String s) {
        StringBuilder b = new StringBuilder("\"");
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '\"': b.append("\\\""); break;
                case '\\': b.append("\\\\"); break;
                case '\n': b.append("\\n"); break;
                case '\r': b.append("\\r"); break;
                case '\t': b.append("\\t"); break;
                default:
                    if (c < 0x20) b.append(String.format("\\u%04x", (int) c));
                    else b.append(c);
            }
        }
        return b.append("\"").toString();
    }

    private void createChannel() {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        NotificationChannel ch = new NotificationChannel(CHANNEL, "Pi 终端", NotificationManager.IMPORTANCE_LOW);
        ch.setShowBadge(false);
        ch.setSound(null, null);
        nm.createNotificationChannel(ch);
    }

    private Notification buildNotification(String text) {
        Intent i = new Intent(this, MainActivity.class);
        i.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, 0, i,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, CHANNEL)
                .setContentTitle("Pi")
                .setContentText(text)
                .setSmallIcon(android.R.drawable.stat_notify_chat)
                .setContentIntent(pi)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .build();
    }

    private void notifyText(String text) {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            nm.notify(NOTIF_ID, buildNotification(text));
        } catch (Throwable t) {
            Log.w(TAG, "notify failed", t);
        }
    }

    private final class Session implements Runnable {
        private final int cols;
        private final int rows;
        private volatile Listener listener;
        private volatile boolean closed;
        private volatile boolean failed;
        private volatile boolean running;
        private volatile boolean sawOutput;
        private volatile int pid = -1;
        private volatile int masterFd = -1;
        private final Object ioLock = new Object();
        private volatile ParcelFileDescriptor pfd;
        private volatile FileInputStream in;
        private volatile FileOutputStream out;
        private Thread thread;

        // 最近输出，供界面重建时回放
        private final ByteArrayOutputStream history = new ByteArrayOutputStream();
        private static final int HISTORY_MAX = 256 * 1024;

        private final boolean shell;

        Session(int cols, int rows, Listener l) {
            this(cols, rows, l, false);
        }

        Session(int cols, int rows, Listener l, boolean shell) {
            this.cols = cols;
            this.rows = rows;
            this.listener = l;
            this.shell = shell;
        }

        void setListener(Listener l) {
            listener = l;
        }

        void attach(Listener l) {
            listener = l;
            byte[] h;
            synchronized (history) {
                h = history.toByteArray();
            }
            if (l != null && h.length > 0) {
                l.onOutput(Base64.encodeToString(h, Base64.NO_WRAP));
            }
        }

        void start() {
            thread = new Thread(this, "pi-session");
            thread.start();
        }

        @Override
        public void run() {
            try {
                boot("正在准备本地运行时…");
                Log.i(TAG, "session start");
                new Thread(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            Thread.sleep(12000);
                        } catch (InterruptedException ignored) {
                        }
                        if (!running && !closed) {
                            boot("仍在启动…（已等待 12 秒，首次展开运行时会比较慢）");
                        }
                    }
                }, "pi-watchdog").start();

                File usr = ensureRuntime();
                boot(shell ? "本地运行时已就绪，正在启动 Shell…" : "本地运行时已就绪，正在启动 Pi…");
                Log.i(TAG, "runtime ready at " + usr);

                File work = workDir();
                File node = new File(usr, "bin/node");
                File cli = new File(usr,
                        "lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js");

                if (!node.isFile()) throw new IOException("缺少 node: " + node);
                if (!cli.isFile()) throw new IOException("缺少 pi: " + cli);

                File approveExt = new File(usr, "share/pi/pi-permission.js");
                java.util.List<String> tuiCmd = new java.util.ArrayList<String>();
                if (shell) {
                    tuiCmd.add(new File(usr, "bin/bash").getAbsolutePath());
                    tuiCmd.add("-l");
                } else {
                    tuiCmd.add(node.getAbsolutePath());
                    tuiCmd.add(cli.getAbsolutePath());
                    if (approveExt.isFile() && pref("extensions", true)) {
                        tuiCmd.add("--extension");
                        tuiCmd.add(approveExt.getAbsolutePath());
                    }
                    addPiFlags(tuiCmd);
                }
                String[] argv = tuiCmd.toArray(new String[0]);
                String[] env = buildEnv(usr);

                int[] pidOut = new int[1];
                Log.i(TAG, "forkpty cwd=" + work.getAbsolutePath() + " node=" + node.getAbsolutePath());
                int fd = Pty.start(work.getAbsolutePath(), argv, env, this.cols, this.rows, pidOut);
                if (fd < 0) throw new IOException("forkpty 失败");
                pid = pidOut[0];
                masterFd = fd;
                Log.i(TAG, "pty started fd=" + fd + " pid=" + pid);

                pfd = ParcelFileDescriptor.adoptFd(fd);
                in = new FileInputStream(pfd.getFileDescriptor());
                out = new FileOutputStream(pfd.getFileDescriptor());

                boot("Pi 进程已启动，等待输出…");

                byte[] buf = new byte[16384];
                ByteArrayOutputStream acc = new ByteArrayOutputStream(16384);
                FileInputStream input = in;
                while (!closed) {
                    int n;
                    try {
                        n = input.read(buf);
                    } catch (IOException e) {
                        break;
                    }
                    if (n <= 0) break;

                    acc.reset();
                    acc.write(buf, 0, n);
                    try {
                        Thread.sleep(6);
                    } catch (InterruptedException ignored) {
                    }
                    try {
                        while (!closed && acc.size() < 131072 && input.available() > 0) {
                            int m = input.read(buf);
                            if (m <= 0) break;
                            acc.write(buf, 0, m);
                        }
                    } catch (IOException ignored) {
                    }
                    emit(acc.toByteArray());
                }
            } catch (Throwable t) {
                Log.e(TAG, "session failed", t);
                failed = true;
                postState("error", stackTrace(t));
            }

            int code = -1;
            if (pid > 0) {
                try {
                    code = Pty.waitFor(pid);
                } catch (Throwable ignored) {
                }
            }
            if (!closed && !failed) {
                postState("exited", String.valueOf(code));
            }
            synchronized (lock) {
                if (session == this) session = null;
            }
            if (!closed) {
                try {
                    stopForeground(true);
                } catch (Throwable ignored) {
                }
                stopSelf();
            }
            cleanup();
        }

        private void emit(byte[] data) {
            if (!sawOutput) {
                sawOutput = true;
                running = true;
                Log.i(TAG, "first output " + data.length + " bytes");
                postState("running", "");
            }
            synchronized (history) {
                history.write(data, 0, data.length);
                if (history.size() > HISTORY_MAX) {
                    byte[] all = history.toByteArray();
                    history.reset();
                    history.write(all, all.length - HISTORY_MAX, HISTORY_MAX);
                }
            }
            postOutput(data);
        }

        void write(byte[] data) {
            FileOutputStream o;
            synchronized (ioLock) {
                o = out;
            }
            if (o == null) return;
            try {
                o.write(data);
                o.flush();
            } catch (IOException ignored) {
            }
        }

        void resize(int cols, int rows) {
            int fd = masterFd;
            if (fd >= 0) {
                try {
                    Pty.resize(fd, cols, rows);
                } catch (Throwable ignored) {
                }
            }
        }

        void winch() {
            int p = pid;
            if (p > 0) {
                try {
                    Pty.winch(p);
                } catch (Throwable ignored) {
                }
            }
        }

        void close() {
            closed = true;
            int p = pid;
            if (p > 0) {
                try {
                    android.os.Process.sendSignal(p, 1);
                } catch (Throwable ignored) {
                }
                try {
                    android.os.Process.sendSignal(p, 15);
                } catch (Throwable ignored) {
                }
            }
            closeIo();
        }

        void join(long ms) {
            Thread t = thread;
            if (t != null) {
                try {
                    t.join(ms);
                } catch (InterruptedException ignored) {
                }
            }
        }

        private void closeIo() {
            synchronized (ioLock) {
                FileOutputStream o = out;
                out = null;
                if (o != null) {
                    try { o.close(); } catch (Throwable ignored) { }
                }
                FileInputStream i = in;
                in = null;
                if (i != null) {
                    try { i.close(); } catch (Throwable ignored) { }
                }
                ParcelFileDescriptor p = pfd;
                pfd = null;
                if (p != null) {
                    try { p.close(); } catch (Throwable ignored) { }
                }
            }
        }

        private void cleanup() {
            closeIo();
            masterFd = -1;
        }
    }

    private final class RpcSession implements Runnable {
        private volatile Listener listener;
        private volatile boolean closed;
        private volatile Process process;
        private volatile OutputStream stdin;
        private final Object ioLock = new Object();
        private Thread thread;

        RpcSession(Listener l) {
            listener = l;
        }

        void setListener(Listener l) {
            listener = l;
        }

        void start() {
            thread = new Thread(this, "pi-rpc");
            thread.start();
        }

        @Override
        public void run() {
            try {
                boot("正在启动 Pi 聊天…");
                Log.i(TAG, "rpc start");
                File usr = ensureRuntime();
                File work = workDir();
                File node = new File(usr, "bin/node");
                File cli = new File(usr,
                        "lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js");
                if (!node.isFile()) throw new IOException("缺少 node: " + node);
                if (!cli.isFile()) throw new IOException("缺少 pi: " + cli);

                File chatSessions = new File(getFilesDir(), "home/.pi/chat-sessions");
                chatSessions.mkdirs();
                java.util.List<String> rpcCmd = new java.util.ArrayList<String>();
                rpcCmd.add(node.getAbsolutePath());
                rpcCmd.add(cli.getAbsolutePath());
                rpcCmd.add("--mode");
                rpcCmd.add("rpc");
                rpcCmd.add("--continue");
                rpcCmd.add("--session-dir");
                rpcCmd.add(chatSessions.getAbsolutePath());
                File approveExt = new File(usr, "share/pi/pi-permission.js");
                if (approveExt.isFile() && pref("extensions", true)) {
                    rpcCmd.add("--extension");
                    rpcCmd.add(approveExt.getAbsolutePath());
                }
                addPiFlags(rpcCmd);
                ProcessBuilder pb = new ProcessBuilder(rpcCmd);
                pb.directory(work);
                pb.environment().clear();
                for (String e : buildEnv(usr)) {
                    int i = e.indexOf('=');
                    if (i > 0) {
                        pb.environment().put(e.substring(0, i), e.substring(i + 1));
                    }
                }
                pb.redirectErrorStream(false);

                Process p = pb.start();
                process = p;
                stdin = p.getOutputStream();
                Log.i(TAG, "rpc process started pid=" + pidOf(p));

                final InputStream err = p.getErrorStream();
                new Thread(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            BufferedReader r = new BufferedReader(new InputStreamReader(err, "UTF-8"));
                            String line;
                            while (!closed && (line = r.readLine()) != null) {
                                postRpcLog(line);
                            }
                        } catch (Throwable ignored) {
                        }
                    }
                }, "pi-rpc-err").start();

                postRpcState("running", "");
                BufferedReader reader = new BufferedReader(new InputStreamReader(p.getInputStream(), "UTF-8"));
                String line;
                while (!closed && (line = reader.readLine()) != null) {
                    postRpcLine(line);
                }

                int code = -1;
                try {
                    code = p.waitFor();
                } catch (InterruptedException ignored) {
                }
                if (!closed) {
                    postRpcState("exited", String.valueOf(code));
                }
            } catch (Throwable t) {
                Log.e(TAG, "rpc failed", t);
                if (!closed) {
                    postRpcState("error", stackTrace(t));
                }
            } finally {
                synchronized (lock) {
                    if (rpc == this) rpc = null;
                }
                if (!closed) {
                    try {
                        stopForeground(true);
                    } catch (Throwable ignored) {
                    }
                    stopSelf();
                }
                closeQuietly();
            }
        }

        void send(String json) {
            OutputStream o = stdin;
            if (o == null) return;
            try {
                synchronized (ioLock) {
                    o.write((json + "\n").getBytes("UTF-8"));
                    o.flush();
                }
            } catch (IOException ignored) {
            }
        }

        void close() {
            closed = true;
            closeQuietly();
        }

        void join(long ms) {
            Thread t = thread;
            if (t != null) {
                try {
                    t.join(ms);
                } catch (InterruptedException ignored) {
                }
            }
        }

        private void closeQuietly() {
            synchronized (ioLock) {
                OutputStream o = stdin;
                stdin = null;
                if (o != null) {
                    try { o.close(); } catch (Throwable ignored) { }
                }
            }
            Process p = process;
            if (p != null) {
                try { p.destroy(); } catch (Throwable ignored) { }
            }
        }

        private int pidOf(Process p) {
            try {
                java.lang.reflect.Method m = Process.class.getMethod("pid");
                return ((Number) m.invoke(p)).intValue();
            } catch (Throwable ignored) {
                return -1;
            }
        }
    }

    private final class AuthSession implements Runnable {
        private final String provider;
        private volatile Listener listener;
        private volatile boolean closed;
        private volatile int pid = -1;
        private volatile int masterFd = -1;
        private volatile ParcelFileDescriptor pfd;
        private volatile FileInputStream in;
        private volatile FileOutputStream out;
        private final Object ioLock = new Object();
        private Thread thread;
        private final StringBuilder recent = new StringBuilder();

        AuthSession(String provider, Listener l) {
            this.provider = provider;
            this.listener = l;
        }

        void setListener(Listener l) {
            listener = l;
        }

        void start() {
            thread = new Thread(this, "pi-auth");
            thread.start();
        }

        @Override
        public void run() {
            try {
                boot("正在登录 " + provider + "…");
                File usr = ensureRuntime();
                File work = workDir();
                File node = new File(usr, "bin/node");
                File cli = new File(usr,
                        "lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js");
                if (!node.isFile()) throw new IOException("缺少 node: " + node);
                if (!cli.isFile()) throw new IOException("缺少 pi: " + cli);

                String[] argv = new String[]{
                        node.getAbsolutePath(), cli.getAbsolutePath(),
                        "auth", "login", provider, "--no-browser"
                };
                int[] pidOut = new int[1];
                int fd = Pty.start(work.getAbsolutePath(), argv, buildEnv(usr), 200, 50, pidOut);
                if (fd < 0) throw new IOException("forkpty 失败");
                pid = pidOut[0];
                masterFd = fd;
                pfd = ParcelFileDescriptor.adoptFd(fd);
                in = new FileInputStream(pfd.getFileDescriptor());
                out = new FileOutputStream(pfd.getFileDescriptor());
                Log.i(TAG, "auth started provider=" + provider + " pid=" + pid);
                postAuthState("running", provider);

                byte[] buf = new byte[4096];
                while (!closed) {
                    int n;
                    try {
                        n = in.read(buf);
                    } catch (IOException e) {
                        break;
                    }
                    if (n <= 0) break;
                    String text = stripAnsi(new String(buf, 0, n, "UTF-8"));
                    if (text.length() > 0) {
                        synchronized (recent) {
                            recent.append(text);
                            if (recent.length() > 6000) {
                                recent.delete(0, recent.length() - 6000);
                            }
                        }
                        postAuthLine(text);
                    }
                }

                int code = -1;
                if (pid > 0) {
                    try {
                        code = Pty.waitFor(pid);
                    } catch (Throwable ignored) {
                    }
                }
                if (!closed) {
                    if (code == 0) {
                        postAuthState("success", provider);
                    } else {
                        String tail;
                        synchronized (recent) {
                            tail = recent.toString();
                        }
                        if (tail.length() > 2000) tail = tail.substring(tail.length() - 2000);
                        postAuthState("error", "登录进程退出（" + code + "）\n" + tail);
                    }
                }
            } catch (Throwable t) {
                Log.e(TAG, "auth failed", t);
                if (!closed) postAuthState("error", stackTrace(t));
            } finally {
                synchronized (lock) {
                    if (auth == this) auth = null;
                }
                if (!closed) {
                    try {
                        stopForeground(true);
                    } catch (Throwable ignored) {
                    }
                    stopSelf();
                }
                closeIo();
            }
        }

        void write(String text) {
            FileOutputStream o = out;
            if (o == null) return;
            try {
                synchronized (ioLock) {
                    o.write((text + "\r").getBytes("UTF-8"));
                    o.flush();
                }
            } catch (IOException ignored) {
            }
        }

        void close() {
            closed = true;
            int p = pid;
            if (p > 0) {
                try {
                    android.os.Process.sendSignal(p, 1);
                } catch (Throwable ignored) {
                }
                try {
                    android.os.Process.sendSignal(p, 15);
                } catch (Throwable ignored) {
                }
            }
            closeIo();
        }

        void join(long ms) {
            Thread t = thread;
            if (t != null) {
                try {
                    t.join(ms);
                } catch (InterruptedException ignored) {
                }
            }
        }

        private void closeIo() {
            synchronized (ioLock) {
                if (out != null) {
                    try { out.close(); } catch (Throwable ignored) { }
                    out = null;
                }
                if (in != null) {
                    try { in.close(); } catch (Throwable ignored) { }
                    in = null;
                }
                if (pfd != null) {
                    try { pfd.close(); } catch (Throwable ignored) { }
                    pfd = null;
                }
            }
            masterFd = -1;
        }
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

    private static String stackTrace(Throwable t) {
        try {
            StringWriter sw = new StringWriter();
            t.printStackTrace(new PrintWriter(sw));
            String s = sw.toString();
            return s.length() > 2000 ? s.substring(0, 2000) : s;
        } catch (Throwable ignored) {
            return String.valueOf(t);
        }
    }

    private static String envOr(String name, String def) {
        String v = System.getenv(name);
        return v == null ? def : v;
    }
}