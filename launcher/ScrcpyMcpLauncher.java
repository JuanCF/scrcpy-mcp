import java.io.File;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;

/**
 * Starts the scrcpy server with its options taken from the SCRCPY_MCP_ARGS
 * environment variable instead of the command line.
 *
 * Some Samsung firmwares copy the process command line into a fixed-size buffer
 * while configuring the video encoder and abort the process when it is too long
 * (Genymobile/scrcpy#7169). Started through this class, the command line is
 * just "app_process / ScrcpyMcpLauncher", whatever the options are, and the
 * server runs in the same process with the same arguments it would have read
 * from the command line.
 *
 * The scrcpy server jar must be the first CLASSPATH entry: the server takes it
 * as its own path, to delete it on exit. This launcher is the second one, and
 * deletes itself once loaded.
 *
 * Built by scripts/build-launcher.mjs into src/utils/launcher-jar.ts.
 */
public final class ScrcpyMcpLauncher {
    private static final String TAG = "[scrcpy-mcp-launcher] ";

    private ScrcpyMcpLauncher() {
    }

    public static void main(String[] ignored) throws Throwable {
        String raw = System.getenv("SCRCPY_MCP_ARGS");
        if (raw == null || raw.trim().isEmpty()) {
            System.err.println(TAG + "SCRCPY_MCP_ARGS is not set");
            System.exit(1);
        }

        deleteSelf();

        String[] args = raw.trim().split("\\s+");
        Method main;
        try {
            main = Class.forName("com.genymobile.scrcpy.Server").getMethod("main", String[].class);
        } catch (ReflectiveOperationException e) {
            System.err.println(TAG + "cannot find the scrcpy server: " + e);
            System.exit(1);
            return;
        }

        try {
            main.invoke(null, (Object) args);
        } catch (InvocationTargetException e) {
            throw e.getCause();
        }
    }

    private static void deleteSelf() {
        String[] paths = System.getProperty("java.class.path").split(File.pathSeparator);
        if (paths.length > 1) {
            new File(paths[1]).delete();
        }
    }
}
