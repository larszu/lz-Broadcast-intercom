package de.zumpelars.lzintercom;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import android.content.Context;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.junit.Test;
import org.junit.runner.RunWith;

/**
 * Die Suche gegen einen Dienst, den dasselbe Geraet anmeldet. Der Rechner mit
 * dem Kern steckt fuer den Emulator hinter NAT, sein mDNS kommt dort nicht an.
 */
@RunWith(AndroidJUnit4.class)
public class CoreFinderTest {

    private static final class Registered implements NsdManager.RegistrationListener {

        @Override
        public void onRegistrationFailed(NsdServiceInfo service, int errorCode) {}

        @Override
        public void onUnregistrationFailed(NsdServiceInfo service, int errorCode) {}

        @Override
        public void onServiceRegistered(NsdServiceInfo service) {}

        @Override
        public void onServiceUnregistered(NsdServiceInfo service) {}
    }

    private static CoreFinder.Core find(CoreFinder finder, String name) {
        for (CoreFinder.Core core : finder.cores()) if (core.name.equals(name)) return core;
        return null;
    }

    private static CoreFinder.Core waitFor(CoreFinder finder, String name, boolean present) throws InterruptedException {
        long end = System.currentTimeMillis() + 60_000;
        CoreFinder.Core core = find(finder, name);
        while ((core != null) != present && System.currentTimeMillis() < end) {
            Thread.sleep(200);
            core = find(finder, name);
        }
        return core;
    }

    @Test
    public void findsAnAnnouncedCoreAndForgetsItAgain() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        NsdManager nsd = (NsdManager) context.getSystemService(Context.NSD_SERVICE);
        String name = "Probe " + System.nanoTime();
        NsdServiceInfo service = new NsdServiceInfo();
        service.setServiceName(name);
        service.setServiceType(CoreFinder.SERVICE_TYPE);
        service.setPort(4001);
        Registered registered = new Registered();
        nsd.registerService(service, NsdManager.PROTOCOL_DNS_SD, registered);

        CoreFinder finder = new CoreFinder(context);
        finder.start();
        finder.start();
        try {
            CoreFinder.Core core = waitFor(finder, name, true);
            assertTrue("der angemeldete Kern wird gefunden", core != null);
            assertEquals(4001, core.port);
            assertFalse("mit einer IPv4-Adresse", core.hosts.isEmpty());
            nsd.unregisterService(registered);
            assertTrue("abgemeldet verschwindet er", waitFor(finder, name, false) == null);
        } finally {
            finder.stop();
            finder.stop();
        }
        assertTrue(finder.cores().isEmpty());
    }
}
