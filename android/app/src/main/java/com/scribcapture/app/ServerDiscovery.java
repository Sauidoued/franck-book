package com.scribcapture.app;

import android.content.Context;
import android.net.wifi.WifiManager;

import org.json.JSONObject;

import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;

/**
 * Retrouve automatiquement le serveur Franck Book sur le réseau Wi-Fi local.
 *
 * Le téléphone diffuse « FRANCKBOOK_DISCOVER » en UDP sur le port 41234 ; le
 * serveur répond en unicast avec son port réel. Aucun câble USB ni « adb
 * reverse » n'est nécessaire : il suffit que le téléphone et l'ordinateur
 * soient sur le même Wi-Fi.
 */
final class ServerDiscovery {
    static final int PORT = 41234;
    static final String PACKET = "FRANCKBOOK_DISCOVER";

    private static final int TIMEOUT_MS = 2600;
    private static final int RECEIVE_TIMEOUT_MS = 600;

    private ServerDiscovery() {}

    /** Renvoie « http://192.168.x.x:3000 » si un serveur répond, sinon null. */
    static String discover(Context context) {
        WifiManager.MulticastLock lock = null;
        DatagramSocket socket = null;
        try {
            WifiManager wifi = (WifiManager) context.getApplicationContext()
                .getSystemService(Context.WIFI_SERVICE);
            if (wifi != null) {
                lock = wifi.createMulticastLock("franck-book-discovery");
                lock.setReferenceCounted(false);
                lock.acquire();
            }

            socket = new DatagramSocket();
            socket.setBroadcast(true);
            socket.setSoTimeout(RECEIVE_TIMEOUT_MS);

            byte[] request = PACKET.getBytes(StandardCharsets.UTF_8);
            InetAddress broadcast = InetAddress.getByName("255.255.255.255");
            DatagramPacket out = new DatagramPacket(request, request.length, broadcast, PORT);

            long deadline = System.currentTimeMillis() + TIMEOUT_MS;
            int sends = 0;
            byte[] buffer = new byte[2048];

            while (System.currentTimeMillis() < deadline) {
                if (sends < 2) {
                    try {
                        socket.send(out);
                    } catch (Exception ignored) {
                        // Le réseau Wi-Fi est peut-être indisponible : on retentera.
                    }
                    sends += 1;
                }
                try {
                    DatagramPacket in = new DatagramPacket(buffer, buffer.length);
                    socket.receive(in);
                    String text = new String(
                        in.getData(), in.getOffset(), in.getLength(), StandardCharsets.UTF_8
                    );
                    JSONObject reply = new JSONObject(text);
                    if (!"franck-book".equals(reply.optString("app"))) continue;

                    int port = reply.optInt("port", 3000);
                    if (port < 1 || port > 65535) port = 3000;

                    String host = in.getAddress() == null ? null : in.getAddress().getHostAddress();
                    if (host == null || host.isEmpty()) continue;
                    return "http://" + host + ":" + port;
                } catch (SocketTimeoutException timeout) {
                    // Aucune réponse pour l'instant : nouvel essai jusqu'à la fin du délai.
                }
            }
            return null;
        } catch (Exception e) {
            return null;
        } finally {
            if (socket != null) socket.close();
            if (lock != null) {
                try {
                    lock.release();
                } catch (Exception ignored) {
                    // Verrou déjà libéré.
                }
            }
        }
    }
}
