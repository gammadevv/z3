package com.zeta.z3;

import android.content.Intent;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "ZetaAname")
public class ZetaAnamePlugin extends Plugin {
    @PluginMethod
    public void play(PluginCall call) {
        String id = call.getString("id", "");
        if (id == null || !id.matches("[a-zA-Z0-9_-]{1,80}")) {
            call.reject("Invalid Aname title");
            return;
        }
        getActivity().startActivity(new Intent(getActivity(), AnameActivity.class).putExtra("id", id));
        call.resolve();
    }
}
