/*
 * 应用自带的 Python。只用应用包里的文件，和电脑上装没装 Python、装了哪一版都没有关系。
 *
 *     deepmind-engine <模块名> [参数…]     例如 deepmind-engine app.desktop /tmp/x.sock
 */
#include <Python.h>
#include <libgen.h>
#include <limits.h>
#include <mach-o/dyld.h>
#include <signal.h>
#include <stdlib.h>

static void stop_on_error(PyStatus status) {
    if (PyStatus_Exception(status)) Py_ExitStatusException(status);
}

int main(int argc, char **argv) {
    if (argc < 2) {
        fprintf(stderr, "用法：deepmind-engine <模块名> [参数…]\n");
        return 2;
    }

    /* …/Contents/Helpers/deepmind-engine → …/Contents/Resources */
    char raw[PATH_MAX], program[PATH_MAX], resources[PATH_MAX];
    uint32_t size = sizeof raw;
    if (_NSGetExecutablePath(raw, &size) != 0 || realpath(raw, program) == NULL) return 2;
    char *contents = dirname(dirname(program));
    snprintf(resources, sizeof resources, "%s/Resources", contents);

    /* 隔离模式不装 Python 的默认信号处理。窗口取消请求后，写到已关闭的套接字
     * 只应让这一条连接报 EPIPE，不能让其他对话共用的引擎也跟着退出。 */
    if (signal(SIGPIPE, SIG_IGN) == SIG_ERR) {
        perror("SIGPIPE");
        return 1;
    }

    PyPreConfig before;
    PyPreConfig_InitIsolatedConfig(&before);
    before.utf8_mode = 1; /* 双击打开时没有语言环境变量，中文也要正常 */
    stop_on_error(Py_PreInitialize(&before));

    PyConfig config;
    PyConfig_InitIsolatedConfig(&config); /* 不看用户的 PYTHONPATH 之类 */
    config.site_import = 0;               /* site 会把构建机上的全局 site-packages 加回来 */
    config.write_bytecode = 0;            /* 应用包是签过名的，运行时不能往里写 */
    config.module_search_paths_set = 1;
    static const char *const folders[] = {
        "backend", "packages", "python/lib/python" PYVER, "python/lib/python" PYVER "/lib-dynload",
    };
    for (size_t i = 0; i < sizeof folders / sizeof *folders; i++) {
        char path[PATH_MAX];
        snprintf(path, sizeof path, "%s/%s", resources, folders[i]);
        wchar_t *wide = Py_DecodeLocale(path, NULL);
        stop_on_error(PyWideStringList_Append(&config.module_search_paths, wide));
        PyMem_RawFree(wide);
    }
    char home[PATH_MAX];
    snprintf(home, sizeof home, "%s/python", resources);
    stop_on_error(PyConfig_SetBytesString(&config, &config.home, home));
    stop_on_error(PyConfig_SetBytesString(&config, &config.run_module, argv[1]));
    config.parse_argv = 0;
    stop_on_error(PyConfig_SetBytesArgv(&config, argc - 1, argv + 1));

    PyStatus status = Py_InitializeFromConfig(&config);
    PyConfig_Clear(&config);
    stop_on_error(status);
    return Py_RunMain();
}
