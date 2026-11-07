package cl.restaurante.meseros

import android.app.job.JobParameters
import android.app.job.JobService
import kotlin.concurrent.thread

class SyncService : JobService() {
    companion object { val syncLock = Any() }
    override fun onStartJob(params: JobParameters): Boolean {
        thread {
            val store = Store(applicationContext)
            try { if (store.token() != null) synchronized(syncLock) { LocalApi(applicationContext, store).sync() } }
            finally { store.close(); jobFinished(params, false) }
        }
        return true
    }
    override fun onStopJob(params: JobParameters) = true
}
