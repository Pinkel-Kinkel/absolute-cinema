package app.cinema.player.plugin;

import android.util.Log;
import java.io.BufferedReader;
import java.io.File;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Tiny 127.0.0.1 HTTP Range server for offline video files inside the app's offline directory.
 * Avoids Capacitor WebViewLocalServer's 32-bit available() / missing skip() limits on >2 GB videos.
 */
final class LocalMediaServer {

    private static final String TAG = "CinemaLocalMedia";
    private static final int CHUNK_SIZE = 64 * 1024;

    private final File rootDir;
    private final String token;
    private ServerSocket serverSocket;
    private Thread acceptThread;
    private ExecutorService workers;
    private volatile boolean running;

    LocalMediaServer(File rootDir) {
        this.rootDir = rootDir;
        byte[] rnd = new byte[16];
        new SecureRandom().nextBytes(rnd);
        StringBuilder sb = new StringBuilder(32);
        for (byte b : rnd) {
            sb.append(String.format(Locale.US, "%02x", b & 0xff));
        }
        this.token = sb.toString();
    }

    synchronized void start() throws IOException {
        if (running && serverSocket != null && !serverSocket.isClosed()) {
            return;
        }
        if (!rootDir.exists()) {
            rootDir.mkdirs();
        }
        serverSocket = new ServerSocket(0, 32, InetAddress.getByName("127.0.0.1"));
        workers = Executors.newCachedThreadPool(r -> {
            Thread t = new Thread(r, "CinemaMediaWorker");
            t.setDaemon(true);
            return t;
        });
        running = true;
        acceptThread = new Thread(this::acceptLoop, "CinemaMediaAccept");
        acceptThread.setDaemon(true);
        acceptThread.start();
    }

    synchronized void stop() {
        running = false;
        if (serverSocket != null) {
            try {
                serverSocket.close();
            } catch (IOException ignored) {}
            serverSocket = null;
        }
        if (workers != null) {
            workers.shutdownNow();
            workers = null;
        }
    }

    synchronized String urlFor(String relPath) {
        if (!running || serverSocket == null || serverSocket.isClosed()) {
            try {
                start();
            } catch (IOException e) {
                Log.w(TAG, "Failed to start local media server", e);
                return null;
            }
        }
        String clean = relPath.replace('\\', '/').replaceAll("^/+", "");
        return "http://127.0.0.1:" + serverSocket.getLocalPort() + "/" + token + "/" + clean;
    }

    /** Same-origin, CORS-open address for a remote video, so the player can analyse its audio (subtitle sync). */
    synchronized String proxyUrlFor(String remoteUrl) {
        if (!running || serverSocket == null || serverSocket.isClosed()) {
            try { start(); } catch (IOException e) { Log.w(TAG, "Failed to start local media server", e); return null; }
        }
        try {
            return "http://127.0.0.1:" + serverSocket.getLocalPort() + "/" + token + "/proxy?u=" + java.net.URLEncoder.encode(remoteUrl, "UTF-8");
        } catch (java.io.UnsupportedEncodingException e) {
            return null;
        }
    }

    /** Streams a remote http(s) file through to the WebView with the caller's Range and an open CORS header. */
    private void proxy(OutputStream out, String method, String query, String range) throws IOException {
        String target = null;
        for (String kv : query.split("&")) {
            if (kv.startsWith("u=")) target = URLDecoder.decode(kv.substring(2), "UTF-8");
        }
        if (target == null || !(target.startsWith("https://") || target.startsWith("http://"))) {
            sendSimple(out, 400, "Bad Request");
            return;
        }
        java.net.HttpURLConnection conn = null;
        try {
            java.net.URL url = new java.net.URL(target);
            for (int hop = 0; hop < 6; hop++) {
                conn = (java.net.HttpURLConnection) url.openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(30000);
                conn.setRequestMethod("HEAD".equals(method) ? "HEAD" : "GET");
                if (range != null) conn.setRequestProperty("Range", range);
                int code = conn.getResponseCode();
                if (code >= 300 && code < 400 && conn.getHeaderField("Location") != null) {
                    url = new java.net.URL(url, conn.getHeaderField("Location"));
                    conn.disconnect();
                    continue;
                }
                break;
            }
            int code = conn.getResponseCode();
            StringBuilder resp = new StringBuilder();
            resp.append("HTTP/1.1 ").append(code).append(code == 206 ? " Partial Content" : code == 200 ? " OK" : " Status").append("\r\n");
            for (String h : new String[] { "Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "Last-Modified", "ETag" }) {
                String v = conn.getHeaderField(h);
                if (v != null) resp.append(h).append(": ").append(v).append("\r\n");
            }
            if (conn.getHeaderField("Accept-Ranges") == null) resp.append("Accept-Ranges: bytes\r\n");
            resp.append("Access-Control-Allow-Origin: *\r\n");
            resp.append("Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges\r\n");
            resp.append("Connection: close\r\n\r\n");
            out.write(resp.toString().getBytes(StandardCharsets.US_ASCII));
            if (!"HEAD".equals(method)) {
                java.io.InputStream in = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
                if (in != null) {
                    byte[] buf = new byte[CHUNK_SIZE];
                    int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                    in.close();
                }
            }
            out.flush();
        } catch (IOException e) {
            // the player closed the connection (seek / stop) or the remote failed
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private void acceptLoop() {
        while (running && serverSocket != null && !serverSocket.isClosed()) {
            try {
                Socket client = serverSocket.accept();
                ExecutorService pool = workers;
                if (pool != null && !pool.isShutdown()) {
                    pool.execute(() -> handleClient(client));
                } else {
                    client.close();
                }
            } catch (IOException e) {
                if (running) {
                    Log.w(TAG, "Accept error", e);
                }
            }
        }
    }

    private void handleClient(Socket socket) {
        try (Socket s = socket) {
            s.setSoTimeout(60000);
            BufferedReader reader = new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.US_ASCII));
            OutputStream out = s.getOutputStream();

            String requestLine = reader.readLine();
            if (requestLine == null || requestLine.isEmpty()) return;
            String[] parts = requestLine.split(" ");
            if (parts.length < 2) {
                sendSimple(out, 400, "Bad Request");
                return;
            }
            String method = parts[0].toUpperCase(Locale.US);
            String rawTarget = parts[1];

            Map<String, String> headers = new HashMap<>();
            String line;
            while ((line = reader.readLine()) != null && !line.isEmpty()) {
                int idx = line.indexOf(':');
                if (idx > 0) {
                    headers.put(line.substring(0, idx).trim().toLowerCase(Locale.US), line.substring(idx + 1).trim());
                }
            }

            if ("OPTIONS".equals(method)) {
                String resp =
                    "HTTP/1.1 204 No Content\r\n" +
                    "Access-Control-Allow-Origin: *\r\n" +
                    "Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n" +
                    "Access-Control-Allow-Headers: Range\r\n" +
                    "Connection: close\r\n\r\n";
                out.write(resp.getBytes(StandardCharsets.US_ASCII));
                out.flush();
                return;
            }
            if (!"GET".equals(method) && !"HEAD".equals(method)) {
                sendSimple(out, 405, "Method Not Allowed");
                return;
            }

            int q = rawTarget.indexOf('?');
            String pathOnly = q >= 0 ? rawTarget.substring(0, q) : rawTarget;
            String prefix = "/" + token + "/";
            if (!pathOnly.startsWith(prefix)) {
                sendSimple(out, 403, "Forbidden");
                return;
            }
            if (pathOnly.equals(prefix + "proxy") && q >= 0) {
                proxy(out, method, rawTarget.substring(q + 1), headers.get("range"));
                return;
            }
            String rel = URLDecoder.decode(pathOnly.substring(prefix.length()), "UTF-8");
            if (rel.isEmpty() || rel.contains("\0") || rel.contains("\\")) {
                sendSimple(out, 400, "Bad Request");
                return;
            }

            File target = new File(rootDir, rel);
            String rootCanon = rootDir.getCanonicalPath();
            String targetCanon = target.getCanonicalPath();
            if (!targetCanon.startsWith(rootCanon + File.separator) || !target.isFile()) {
                sendSimple(out, 404, "Not Found");
                return;
            }

            long total = target.length();
            long start = 0;
            long end = total > 0 ? total - 1 : 0;
            boolean partial = false;

            String rangeHeader = headers.get("range");
            if (rangeHeader != null && rangeHeader.toLowerCase(Locale.US).startsWith("bytes=")) {
                String spec = rangeHeader.substring(6).trim();
                int comma = spec.indexOf(',');
                if (comma >= 0) spec = spec.substring(0, comma).trim();
                int dash = spec.indexOf('-');
                if (dash >= 0) {
                    String sPart = spec.substring(0, dash).trim();
                    String ePart = spec.substring(dash + 1).trim();
                    try {
                        if (sPart.isEmpty() && !ePart.isEmpty()) {
                            long suffix = Long.parseLong(ePart);
                            start = Math.max(0, total - suffix);
                            end = Math.max(0, total - 1);
                            partial = true;
                        } else if (!sPart.isEmpty()) {
                            start = Long.parseLong(sPart);
                            end = ePart.isEmpty() ? total - 1 : Math.min(total - 1, Long.parseLong(ePart));
                            partial = true;
                        }
                    } catch (NumberFormatException ignored) {
                        sendRangeError(out, total);
                        return;
                    }
                    if (total == 0 || start < 0 || start >= total || end < start) {
                        sendRangeError(out, total);
                        return;
                    }
                }
            }

            long contentLength = total == 0 ? 0 : (end - start + 1);
            String mime = mimeFor(target.getName());
            StringBuilder resp = new StringBuilder();
            resp.append(partial ? "HTTP/1.1 206 Partial Content\r\n" : "HTTP/1.1 200 OK\r\n");
            resp.append("Content-Type: ").append(mime).append("\r\n");
            resp.append("Accept-Ranges: bytes\r\n");
            resp.append("Content-Length: ").append(contentLength).append("\r\n");
            if (partial) {
                resp.append("Content-Range: bytes ").append(start).append("-").append(end).append("/").append(total).append("\r\n");
            }
            resp.append("Access-Control-Allow-Origin: *\r\n");
            resp.append("Cache-Control: no-store\r\n");
            resp.append("Connection: close\r\n\r\n");
            out.write(resp.toString().getBytes(StandardCharsets.US_ASCII));

            if ("HEAD".equals(method) || contentLength == 0) {
                out.flush();
                return;
            }

            try (RandomAccessFile raf = new RandomAccessFile(target, "r")) {
                raf.seek(start);
                byte[] buf = new byte[CHUNK_SIZE];
                long left = contentLength;
                while (left > 0 && running) {
                    int n = raf.read(buf, 0, (int) Math.min(buf.length, left));
                    if (n < 0) break;
                    out.write(buf, 0, n);
                    left -= n;
                }
                out.flush();
            }
        } catch (IOException ignored) {
            // Client closed connection mid-stream (normal on video seek).
        }
    }

    private static void sendSimple(OutputStream out, int code, String reason) throws IOException {
        String resp =
            "HTTP/1.1 " + code + " " + reason + "\r\n" +
            "Content-Length: 0\r\n" +
            "Access-Control-Allow-Origin: *\r\n" +
            "Connection: close\r\n\r\n";
        out.write(resp.getBytes(StandardCharsets.US_ASCII));
        out.flush();
    }

    private static void sendRangeError(OutputStream out, long total) throws IOException {
        String resp =
            "HTTP/1.1 416 Range Not Satisfiable\r\n" +
            "Content-Range: bytes */" + total + "\r\n" +
            "Content-Length: 0\r\n" +
            "Access-Control-Allow-Origin: *\r\n" +
            "Connection: close\r\n\r\n";
        out.write(resp.getBytes(StandardCharsets.US_ASCII));
        out.flush();
    }

    private static String mimeFor(String name) {
        String lower = name.toLowerCase(Locale.US);
        if (lower.endsWith(".mp4") || lower.endsWith(".m4v")) return "video/mp4";
        if (lower.endsWith(".mkv")) return "video/x-matroska";
        if (lower.endsWith(".webm")) return "video/webm";
        if (lower.endsWith(".mov")) return "video/quicktime";
        if (lower.endsWith(".avi")) return "video/x-msvideo";
        if (lower.endsWith(".ts") || lower.endsWith(".m2ts")) return "video/mp2t";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".json")) return "application/json; charset=utf-8";
        return "application/octet-stream";
    }
}
