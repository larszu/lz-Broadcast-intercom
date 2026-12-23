package de.zumpelars.lzintercom;

import android.os.Bundle;
import android.view.WindowManager;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(CoreFinderPlugin.class);
        super.onCreate(savedInstanceState);
        // Die Sprechtaste muss waehrend der Sendung erreichbar bleiben: Der
        // Bildschirm geht nicht von selbst aus, solange die App vorn ist.
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }
}
