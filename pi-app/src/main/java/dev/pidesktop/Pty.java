package dev.pidesktop;

public final class Pty {
    static {
        System.loadLibrary("pty");
    }

    private Pty() {
    }

    public static native int start(String cwd, String[] argv, String[] env, int cols, int rows, int[] pidOut);

    public static native int resize(int fd, int cols, int rows);

    public static native int waitFor(int pid);

    public static native void winch(int pid);
}