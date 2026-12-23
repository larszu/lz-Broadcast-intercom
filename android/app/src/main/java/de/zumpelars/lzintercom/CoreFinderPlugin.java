package de.zumpelars.lzintercom;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Die Suche fuer die Oberflaeche (apps/web/src/lib/kernSuche.ts): `search`
 * liefert den Stand und startet beim ersten Aufruf, `stop` beendet sie.
 */
@CapacitorPlugin(name = "CoreFinder")
public class CoreFinderPlugin extends Plugin {

    private CoreFinder finder;

    @Override
    public void load() {
        finder = new CoreFinder(getContext());
    }

    @PluginMethod
    public void search(PluginCall call) {
        finder.start();
        JSArray cores = new JSArray();
        for (CoreFinder.Core core : finder.cores()) {
            JSObject item = new JSObject();
            item.put("name", core.name);
            item.put("hosts", new JSArray(core.hosts));
            item.put("port", core.port);
            cores.put(item);
        }
        JSObject result = new JSObject();
        result.put("cores", cores);
        call.resolve(result);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        finder.stop();
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        finder.stop();
    }
}
