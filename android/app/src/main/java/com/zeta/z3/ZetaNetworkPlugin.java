package com.zeta.z3;

import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.os.Handler;
import android.os.Looper;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** User-selected route for new Zeta connections. Never change the device default. */
@CapacitorPlugin(name = "ZetaNetwork")
public class ZetaNetworkPlugin extends Plugin {
    private final Handler main = new Handler(Looper.getMainLooper());
    private ConnectivityManager manager;
    private ConnectivityManager.NetworkCallback cellular;
    private ConnectivityManager.NetworkCallback monitor;
    private PluginCall pending;
    private Network bound;
    private final Runnable timeout = () -> stop("Mobile data is unavailable. Check your SIM and data settings.");

    @Override public void load() {
        manager = getContext().getSystemService(ConnectivityManager.class);
    }

    private JSObject state() {
        return new JSObject().put("enabled", bound != null);
    }

    @PluginMethod public void status(PluginCall call) {
        main.post(() -> call.resolve(state()));
    }

    private boolean vpnActive() {
        NetworkCapabilities caps = manager.getNetworkCapabilities(manager.getActiveNetwork());
        return caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN);
    }

    @PluginMethod public void setCellular(PluginCall call) {
        main.post(() -> {
            if (!call.getBoolean("enabled", false)) {
                stop("Canceled");
                call.resolve(state());
                return;
            }
            if (bound != null) { call.resolve(state()); return; }
            if (pending != null) { call.reject("Already connecting to mobile data."); return; }
            pending = call;
            try {
                if (vpnActive()) { stop("Zeta will keep using your VPN."); return; }
                monitor = new ConnectivityManager.NetworkCallback() {
                    @Override public void onCapabilitiesChanged(Network network, NetworkCapabilities caps) {
                        main.post(() -> {
                            if (monitor == this && caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN))
                                stop("Zeta will keep using your VPN.");
                        });
                    }
                };
                manager.registerDefaultNetworkCallback(monitor);
                cellular = new ConnectivityManager.NetworkCallback() {
                    @Override public void onCapabilitiesChanged(Network network, NetworkCapabilities caps) {
                        if (!caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)) return;
                        main.post(() -> {
                            if (cellular != this || pending == null) return;
                            if (vpnActive() || !manager.bindProcessToNetwork(network)) {
                                stop("Android could not switch Zeta to mobile data.");
                                return;
                            }
                            main.removeCallbacks(timeout);
                            bound = network;
                            pending.resolve(state());
                            pending = null;
                            notifyListeners("change", state());
                        });
                    }
                    @Override public void onLost(Network network) {
                        main.post(() -> {
                            if (cellular == this && network.equals(bound)) stop("Mobile data disconnected.");
                        });
                    }
                };
                manager.requestNetwork(new NetworkRequest.Builder()
                    .addTransportType(NetworkCapabilities.TRANSPORT_CELLULAR)
                    .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).build(), cellular);
                main.postDelayed(timeout, 12000);
            } catch (RuntimeException error) {
                stop("Android could not request mobile data.");
            }
        });
    }

    private void unregister(ConnectivityManager.NetworkCallback callback) {
        if (callback == null) return;
        try { manager.unregisterNetworkCallback(callback); }
        catch (IllegalArgumentException ignored) { /* Request was never registered. */ }
    }

    private void stop(String reason) {
        main.removeCallbacks(timeout);
        if (bound != null) {
            manager.bindProcessToNetwork(null);
            bound = null;
            notifyListeners("change", state());
        }
        unregister(cellular);
        unregister(monitor);
        cellular = monitor = null;
        if (pending != null) pending.reject(reason);
        pending = null;
    }

    @Override protected void handleOnDestroy() {
        main.post(() -> stop("Zeta closed."));
    }
}
