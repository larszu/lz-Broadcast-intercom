package de.zumpelars.lzintercom;

import android.content.Context;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Findet Intercom-Kerne im lokalen Netz: sie melden sich per mDNS als
 * `_lzintercom._tcp` an (apps/server/src/discovery.ts).
 */
final class CoreFinder {

    static final String SERVICE_TYPE = "_lzintercom._tcp";

    static final class Core {

        final String name;
        final List<String> hosts;
        final int port;

        Core(String name, List<String> hosts, int port) {
            this.name = name;
            this.hosts = hosts;
            this.port = port;
        }
    }

    private final NsdManager nsd;
    private final WifiManager.MulticastLock lock;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Map<String, Core> cores = new LinkedHashMap<>();
    /** Gefunden, Adresse noch unbekannt. Android loest nur einen Dienst zur Zeit auf. */
    private final ArrayDeque<NsdServiceInfo> waiting = new ArrayDeque<>();
    private boolean resolving;
    private NsdManager.DiscoveryListener listener;

    CoreFinder(Context context) {
        Context app = context.getApplicationContext();
        nsd = (NsdManager) app.getSystemService(Context.NSD_SERVICE);
        WifiManager wifi = (WifiManager) app.getSystemService(Context.WIFI_SERVICE);
        lock = wifi == null ? null : wifi.createMulticastLock("lz-intercom-suche");
        if (lock != null) lock.setReferenceCounted(false);
    }

    synchronized List<Core> cores() {
        return new ArrayList<>(cores.values());
    }

    /** Laeuft die Suche schon, geschieht nichts. */
    synchronized void start() {
        if (listener != null || nsd == null) return;
        if (lock != null) lock.acquire();
        listener = new Listener();
        nsd.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, listener);
    }

    synchronized void stop() {
        if (listener == null) return;
        NsdManager.DiscoveryListener old = listener;
        ended();
        try {
            nsd.stopServiceDiscovery(old);
        } catch (IllegalArgumentException e) {
            // Sie war noch nicht angelaufen oder schon zu Ende.
        }
    }

    private void ended() {
        listener = null;
        cores.clear();
        waiting.clear();
        if (lock != null) lock.release();
    }

    private synchronized void resolveNext() {
        if (resolving || listener == null || waiting.isEmpty()) return;
        resolving = true;
        NsdServiceInfo service = waiting.poll();
        nsd.resolveService(
            service,
            new NsdManager.ResolveListener() {
                @Override
                public void onServiceResolved(NsdServiceInfo info) {
                    resolved(info);
                }

                @Override
                public void onResolveFailed(NsdServiceInfo info, int errorCode) {
                    handler.postDelayed(() -> again(service), 1000);
                }
            }
        );
    }

    private synchronized void resolved(NsdServiceInfo info) {
        resolving = false;
        List<String> hosts = ipv4(info);
        if (listener != null && !hosts.isEmpty()) cores.put(info.getServiceName(), new Core(info.getServiceName(), hosts, info.getPort()));
        resolveNext();
    }

    private synchronized void again(NsdServiceInfo service) {
        resolving = false;
        if (listener != null) waiting.add(service);
        resolveNext();
    }

    private static List<String> ipv4(NsdServiceInfo info) {
        List<InetAddress> all = Build.VERSION.SDK_INT >= 34 ? info.getHostAddresses() : Collections.singletonList(info.getHost());
        List<String> hosts = new ArrayList<>();
        for (InetAddress address : all) if (address instanceof Inet4Address) hosts.add(address.getHostAddress());
        return hosts;
    }

    private final class Listener implements NsdManager.DiscoveryListener {

        @Override
        public void onServiceFound(NsdServiceInfo service) {
            synchronized (CoreFinder.this) {
                if (listener != this) return;
                waiting.add(service);
            }
            resolveNext();
        }

        @Override
        public void onServiceLost(NsdServiceInfo service) {
            synchronized (CoreFinder.this) {
                if (listener != this) return;
                cores.remove(service.getServiceName());
                waiting.removeIf(other -> other.getServiceName().equals(service.getServiceName()));
            }
        }

        /** Der naechste `start` versucht es neu. */
        @Override
        public void onStartDiscoveryFailed(String serviceType, int errorCode) {
            synchronized (CoreFinder.this) {
                if (listener == this) ended();
            }
        }

        @Override
        public void onStopDiscoveryFailed(String serviceType, int errorCode) {}

        @Override
        public void onDiscoveryStarted(String serviceType) {}

        @Override
        public void onDiscoveryStopped(String serviceType) {}
    }
}
