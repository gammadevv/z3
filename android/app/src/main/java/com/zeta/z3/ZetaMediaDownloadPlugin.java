package com.zeta.z3;

import android.net.Uri;
import com.getcapacitor.Plugin;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URL;
import javax.net.ssl.HttpsURLConnection;

@androidx.annotation.OptIn(markerClass = androidx.media3.common.util.UnstableApi.class)
@CapacitorPlugin(name = "ZetaMediaDownload")
public class ZetaMediaDownloadPlugin extends Plugin {
    private static final long MAX_BYTES = 256L * 1024 * 1024;
    private static final int CHUNK = 1024 * 1024;

    private final java.util.concurrent.ExecutorService downloads = java.util.concurrent.Executors.newFixedThreadPool(2);

    @Override protected void handleOnDestroy() {
        downloads.shutdown();
    }

    @PluginMethod public void download(PluginCall call) {
        downloads.execute(() -> {
            File destination = null;
            DownloadingAudioSource.Transfer transfer = null;
            try {
                URL url = new URL(call.getString("url", ""));
                String host = url.getHost();
                if (!"https".equals(url.getProtocol()) || !host.endsWith(".googlevideo.com")
                        || !"/videoplayback".equals(url.getPath()) || url.getRef() != null
                        || (url.getPort() != -1 && url.getPort() != 443) || url.getUserInfo() != null) {
                    throw new IOException("Invalid YouTube media URL.");
                }
                Uri uri = Uri.parse(call.getString("path", ""));
                if (!"file".equals(uri.getScheme()) || uri.getPath() == null) throw new IOException("Invalid temporary file.");
                File file = new File(uri.getPath()).getCanonicalFile();
                File parent = file.getParentFile();
                File data = new File(getContext().getFilesDir(), "zeta/audio").getCanonicalFile();
                File cache = new File(getContext().getCacheDir(), "zeta/audio").getCanonicalFile();
                if ((!data.equals(parent) && !cache.equals(parent)) || !file.getName().endsWith(".part")) {
                    throw new IOException("Invalid temporary file.");
                }
                int length = call.getInt("size", 0);
                if (length < 0 || length > MAX_BYTES) throw new IOException("Invalid audio size.");
                destination = file;
                String key = call.getString("ticket", "");
                String suffix = "." + key + ".part";
                File completed = null;
                if (key.matches("[0-9a-f-]{36}") && file.getName().endsWith(suffix)) {
                    completed = new File(parent, file.getName().substring(0, file.getName().length() - suffix.length()));
                }
                if (length == 0) {
                    copyFile(url, file, completed, key, call.getString("userAgent", ""));
                } else {
                    if (completed != null) transfer = new DownloadingAudioSource.Transfer(file, completed, length);
                    try (FileOutputStream output = new FileOutputStream(destination)) {
                        boolean published = false;
                        for (int offset = 0; offset < length;) {
                            int bytes = Math.min(CHUNK, length - offset);
                            copyRange(url, offset, bytes, output);
                            offset += bytes;
                            if (transfer != null) {
                                transfer.advance(offset);
                                // Some endpoints can serve an initial range but reject continuation.
                                if (!published && (offset == length || offset > CHUNK)) {
                                    publishOpening(key, transfer);
                                    published = true;
                                }
                            }
                        }
                    }
                }
                call.resolve();
            } catch (Exception error) {
                if (transfer != null) transfer.fail();
                if (destination != null) destination.delete();
                call.reject(error.getMessage(), error);
            }
        });
    }

    private void publishOpening(String key, DownloadingAudioSource.Transfer transfer) {
        DownloadingAudioSource.register(key, transfer);
        JSObject data = new JSObject();
        data.put("ticket", key);
        notifyListeners("playable", data);
    }

    // Use the provider's ordinary full-file response when the catalog has no
    // length. Media3 can start as soon as the response identifies its size.
    private void copyFile(URL url, File file, File completed, String key, String userAgent) throws Exception {
        HttpsURLConnection connection = (HttpsURLConnection) url.openConnection();
        connection.setConnectTimeout(10_000);
        connection.setReadTimeout(40_000);
        connection.setRequestProperty("Referer", "https://www.youtube.com/");
        connection.setRequestProperty("User-Agent", userAgent);
        connection.setRequestProperty("Accept-Encoding", "identity");
        DownloadingAudioSource.Transfer transfer = null;
        try {
            int status = connection.getResponseCode();
            if (status != 200) throw new IOException("YouTube media returned HTTP " + status + ".");
            long size = connection.getContentLengthLong();
            if (size > MAX_BYTES) throw new IOException("Audio exceeds the download size limit.");
            if (size > 0 && completed != null) transfer = new DownloadingAudioSource.Transfer(file, completed, size);
            try (InputStream input = connection.getInputStream(); FileOutputStream output = new FileOutputStream(file)) {
                byte[] buffer = new byte[64 * 1024];
                long written = 0;
                boolean published = false;
                int count;
                while ((count = input.read(buffer)) != -1) {
                    written += count;
                    if (written > MAX_BYTES || (size > 0 && written > size)) throw new IOException("Invalid audio length.");
                    output.write(buffer, 0, count);
                    if (transfer != null) {
                        transfer.advance(written);
                        if (!published && written >= Math.min(96 * 1024, size)) {
                            publishOpening(key, transfer);
                            published = true;
                        }
                    }
                }
                if (written == 0 || (size > 0 && written != size)) throw new IOException("Incomplete audio download.");
            }
        } catch (Exception e) {
            if (transfer != null) transfer.fail();
            throw e;
        } finally {
            connection.disconnect();
        }
    }

    private void copyRange(URL base, int offset, int bytes, FileOutputStream output) throws Exception {
        HttpsURLConnection connection = (HttpsURLConnection) base.openConnection();
        connection.setInstanceFollowRedirects(true);
        connection.setConnectTimeout(8000);
        connection.setReadTimeout(12000);
        connection.setRequestProperty("Accept-Encoding", "identity");
        connection.setRequestProperty("Range", "bytes=" + offset + "-" + (offset + bytes - 1));
        try {
            int status = connection.getResponseCode();
            if (status != 200 && status != 206) throw new IOException("YouTube media returned HTTP " + status + ".");
            try (InputStream input = connection.getInputStream()) {
                byte[] buffer = new byte[64 * 1024];
                int remaining = bytes;
                while (remaining > 0) {
                    int read = input.read(buffer, 0, Math.min(buffer.length, remaining));
                    if (read < 0) throw new IOException("YouTube returned an incomplete audio range.");
                    output.write(buffer, 0, read);
                    remaining -= read;
                }
                if (input.read() != -1) throw new IOException("YouTube did not honor the requested audio range.");
            }
        } finally {
            connection.disconnect();
        }
    }
}
