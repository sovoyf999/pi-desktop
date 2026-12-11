/*
 * ptyhost <rows> <cols> <program> [args...]
 *
 * 供 cccodroid 网关的终端页使用（gw/terminal.mjs）：
 *   stdin -> pty，pty -> stdout；fd 3 上一行 "rows cols" 改窗口大小。
 * 子进程是会话首进程，退出码按 128+信号 返回。
 */
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pty.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/prctl.h>
#include <sys/wait.h>
#include <termios.h>
#include <unistd.h>

static int write_all(int fd, const char *buf, size_t len) {
    while (len > 0) {
        ssize_t n = write(fd, buf, len);
        if (n < 0) {
            if (errno == EINTR) continue;
            return -1;
        }
        buf += n;
        len -= (size_t) n;
    }
    return 0;
}

static void set_size(int master, int rows, int cols) {
    struct winsize ws;
    memset(&ws, 0, sizeof(ws));
    ws.ws_row = (unsigned short) (rows > 0 ? rows : 24);
    ws.ws_col = (unsigned short) (cols > 0 ? cols : 80);
    ioctl(master, TIOCSWINSZ, &ws);
}

int main(int argc, char **argv) {
    if (argc < 4) {
        fprintf(stderr, "usage: ptyhost <rows> <cols> <program> [args...]\n");
        return 2;
    }
    int rows = atoi(argv[1]);
    int cols = atoi(argv[2]);
    if (rows <= 0) rows = 24;
    if (cols <= 0) cols = 80;

    struct winsize ws;
    memset(&ws, 0, sizeof(ws));
    ws.ws_row = (unsigned short) rows;
    ws.ws_col = (unsigned short) cols;

    int master = -1;
    pid_t pid = forkpty(&master, NULL, NULL, &ws);
    if (pid < 0) {
        perror("forkpty");
        return 127;
    }
    if (pid == 0) {
        prctl(PR_SET_PDEATHSIG, SIGTERM);
        if (getppid() == 1) _exit(0);
        execvp(argv[3], &argv[3]);
        fprintf(stderr, "exec: %s: %s\r\n", argv[3], strerror(errno));
        _exit(127);
    }

    int ctl = -1;
    if (fcntl(3, F_GETFD) != -1) ctl = 3;

    char ctl_buf[128];
    size_t ctl_len = 0;
    int stdin_open = 1, ctl_open = ctl >= 0;

    for (;;) {
        struct pollfd pfd[3];
        int n = 0;
        int i_master = n; pfd[n].fd = master; pfd[n].events = POLLIN; n++;
        int i_stdin = -1, i_ctl = -1;
        if (stdin_open) { i_stdin = n; pfd[n].fd = 0; pfd[n].events = POLLIN; n++; }
        if (ctl_open) { i_ctl = n; pfd[n].fd = ctl; pfd[n].events = POLLIN; n++; }

        int r = poll(pfd, (nfds_t) n, -1);
        if (r < 0) {
            if (errno == EINTR) continue;
            break;
        }

        if (pfd[i_master].revents & (POLLIN | POLLHUP | POLLERR)) {
            char buf[16384];
            ssize_t got = read(master, buf, sizeof(buf));
            if (got > 0) {
                if (write_all(1, buf, (size_t) got) < 0) break;
            } else if (got == 0 || (got < 0 && errno == EIO)) {
                break;
            }
        }

        if (i_stdin >= 0 && (pfd[i_stdin].revents & (POLLIN | POLLHUP | POLLERR))) {
            char buf[16384];
            ssize_t got = read(0, buf, sizeof(buf));
            if (got > 0) {
                if (write_all(master, buf, (size_t) got) < 0) break;
            } else {
                stdin_open = 0;
                kill(-pid, SIGHUP);
                kill(-pid, SIGKILL);
            }
        }

        if (i_ctl >= 0 && (pfd[i_ctl].revents & (POLLIN | POLLHUP | POLLERR))) {
            char buf[512];
            ssize_t got = read(ctl, buf, sizeof(buf));
            if (got > 0) {
                for (ssize_t k = 0; k < got; k++) {
                    char c = buf[k];
                    if (c == '\n') {
                        int rr = 0, cc = 0;
                        ctl_buf[ctl_len] = '\0';
                        if (sscanf(ctl_buf, "%d %d", &rr, &cc) == 2) {
                            set_size(master, rr, cc);
                            kill(-pid, SIGWINCH);
                        }
                        ctl_len = 0;
                    } else if (ctl_len + 1 < sizeof(ctl_buf)) {
                        ctl_buf[ctl_len++] = c;
                    }
                }
            } else {
                ctl_open = 0;
            }
        }
    }

    int status = 0;
    while (waitpid(pid, &status, 0) < 0 && errno == EINTR) { }
    if (WIFEXITED(status)) return WEXITSTATUS(status);
    if (WIFSIGNALED(status)) return 128 + WTERMSIG(status);
    return 0;
}