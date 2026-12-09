package com.kutlu.belge

import android.annotation.SuppressLint
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.print.PrintAttributes
import android.print.PrintManager
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import androidx.webkit.WebViewAssetLoader
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream

class MainActivity : ComponentActivity() {

    private lateinit var web: WebView
    private lateinit var loader: WebViewAssetLoader

    /** Açılan belgeler: id -> Uri. WebView bunları /doc/<id> adresinden okur. */
    private val docs = HashMap<String, Uri>()
    private var nextId = 1
    private var incoming: String? = null

    private var pickPurpose = ""
    private var saveTemp: File? = null
    private var saveName = ""
    private var saveMime = ""

    private val picker = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
        val data = res.data
        val uris = mutableListOf<Uri>()
        data?.clipData?.let { c -> for (i in 0 until c.itemCount) uris.add(c.getItemAt(i).uri) }
        if (uris.isEmpty()) data?.data?.let { uris.add(it) }
        val arr = JSONArray()
        uris.forEach { uri ->
            keepPermission(uri)
            arr.put(register(uri))
        }
        js("App.onPicked(${JSONObject.quote(pickPurpose)}, $arr)")
    }

    private var photoUri: Uri? = null

    private val cameraLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
        val uri = photoUri
        val arr = JSONArray()
        if (res.resultCode == RESULT_OK && uri != null) arr.put(register(uri))
        js("App.onPicked(${JSONObject.quote(pickPurpose)}, $arr)")
    }

    private val creator = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
        val uri = res.data?.data
        val tmp = saveTemp
        if (uri == null || tmp == null) {
            js("App.onSaved(false, 'Kaydetme iptal edildi', null)")
            return@registerForActivityResult
        }
        try {
            writeTo(uri, tmp)
            keepPermission(uri)
            js("App.onSaved(true, 'Kaydedildi', ${register(uri)})")
        } catch (e: Exception) {
            js("App.onSaved(false, ${JSONObject.quote("Kaydedilemedi: " + e.message)}, null)")
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WebView.setWebContentsDebuggingEnabled(true)

        val assets = WebViewAssetLoader.AssetsPathHandler(this)
        loader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/") { path -> assets.handle(path)?.apply { mimeFor(path)?.let { mimeType = it } } }
            .addPathHandler("/doc/") { path -> docResponse(path) }
            .build()

        web = WebView(this)
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            setSupportZoom(false)
        }
        web.webChromeClient = WebChromeClient()
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                loader.shouldInterceptRequest(request.url)
        }
        web.addJavascriptInterface(Bridge(), "Android")
        setContentView(web)

        handleIntent(intent, startup = true)
        web.loadUrl("https://appassets.androidplatform.net/assets/www/index.html")

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                web.evaluateJavascript("App.back()") { r -> if (r != "true") finish() }
            }
        })
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIntent(intent, startup = false)
    }

    /** Dosya yöneticisinden "Birlikte aç" / "Paylaş" ile gelen belge. */
    private fun handleIntent(intent: Intent?, startup: Boolean) {
        if (intent == null) return
        val uri: Uri = when (intent.action) {
            Intent.ACTION_VIEW, Intent.ACTION_EDIT -> intent.data
            Intent.ACTION_SEND -> streamOf(intent)
            else -> null
        } ?: return
        val info = register(uri).toString()
        if (startup) incoming = info else js("App.openDoc($info)")
    }

    private fun streamOf(intent: Intent): Uri? =
        if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
        else @Suppress("DEPRECATION") intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)

    private fun register(uri: Uri): JSONObject {
        val id = (nextId++).toString()
        docs[id] = uri
        var name = uri.lastPathSegment ?: "belge"
        try {
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                if (c.moveToFirst() && !c.isNull(0)) name = c.getString(0)
            }
        } catch (_: Exception) { }
        return JSONObject().put("id", id).put("name", name).put("mime", contentResolver.getType(uri) ?: "")
            .put("uri", uri.toString())
    }

    private fun keepPermission(uri: Uri) {
        try {
            contentResolver.takePersistableUriPermission(
                uri, Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
            )
        } catch (_: Exception) { }
    }

    /** Betik ve wasm dosyalarına doğru türü ver (WebView tahmini cihaza göre değişebiliyor). */
    private fun mimeFor(path: String): String? = when (path.substringAfterLast('.').lowercase()) {
        "js", "mjs" -> "text/javascript"
        "wasm" -> "application/wasm"
        "css" -> "text/css"
        "json" -> "application/json"
        else -> null
    }

    private fun docResponse(path: String): WebResourceResponse? {
        val uri = docs[path.substringBefore('/')] ?: return null
        return try {
            WebResourceResponse("application/octet-stream", null, contentResolver.openInputStream(uri))
        } catch (e: Exception) {
            null
        }
    }

    private fun writeTo(uri: Uri, src: File) {
        val out = contentResolver.openOutputStream(uri, "wt") ?: error("Dosya açılamadı")
        out.use { o -> src.inputStream().use { it.copyTo(o) } }
    }

    private fun js(code: String) = runOnUiThread { web.evaluateJavascript(code, null) }

    inner class Bridge {

        @JavascriptInterface
        fun takeIncoming(): String = (incoming ?: "").also { incoming = null }

        @JavascriptInterface
        fun pick(purpose: String, mimes: String, multiple: Boolean) = runOnUiThread {
            pickPurpose = purpose
            val i = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "*/*"
                putExtra(Intent.EXTRA_MIME_TYPES, mimes.split(",").toTypedArray())
                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple)
                addFlags(
                    Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                        Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
                )
            }
            picker.launch(i)
        }

        /** Son açılanlar listesinden: erişim hâlâ varsa belgeyi yeniden kaydeder. */
        @JavascriptInterface
        fun reopen(uri: String): String = try {
            val u = Uri.parse(uri)
            contentResolver.openInputStream(u)?.close() ?: error("yok")
            register(u).toString()
        } catch (e: Exception) {
            ""
        }

        @JavascriptInterface
        fun camera(purpose: String) = runOnUiThread {
            pickPurpose = purpose
            val dir = File(cacheDir, "kamera").apply { mkdirs() }
            val old = System.currentTimeMillis() - 86_400_000
            dir.listFiles()?.filter { it.lastModified() < old }?.forEach { it.delete() }
            val f = File(dir, "foto_${System.currentTimeMillis()}.jpg")
            val uri = FileProvider.getUriForFile(this@MainActivity, "$packageName.files", f)
            photoUri = uri
            cameraLauncher.launch(Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
                putExtra(MediaStore.EXTRA_OUTPUT, uri)
                addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            })
        }

        @JavascriptInterface
        fun saveBegin(name: String, mime: String) {
            saveName = name
            saveMime = mime
            saveTemp = File(cacheDir, "kayit.tmp").also { it.delete() }
        }

        @JavascriptInterface
        fun saveChunk(b64: String) {
            FileOutputStream(saveTemp, true).use { it.write(Base64.decode(b64, Base64.DEFAULT)) }
        }

        /** mode: "overwrite" (aynı dosyaya), "new" (farklı kaydet), "share" (paylaş). */
        @JavascriptInterface
        fun saveEnd(mode: String, docId: String) {
            val tmp = saveTemp ?: return
            when (mode) {
                "overwrite" -> {
                    val uri = docs[docId]
                    try {
                        writeTo(uri ?: error("yok"), tmp)
                        js("App.onSaved(true, 'Kaydedildi', null)")
                    } catch (e: Exception) {
                        // Yazma izni yoksa "Farklı kaydet"e düş.
                        saveEnd("new", docId)
                    }
                }
                "new" -> runOnUiThread {
                    creator.launch(Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = saveMime
                        putExtra(Intent.EXTRA_TITLE, saveName)
                    })
                }
                "share" -> runOnUiThread {
                    val dir = File(cacheDir, "paylas").apply { mkdirs(); listFiles()?.forEach { it.delete() } }
                    val f = File(dir, saveName)
                    tmp.copyTo(f, overwrite = true)
                    val uri = FileProvider.getUriForFile(this@MainActivity, "$packageName.files", f)
                    val send = Intent(Intent.ACTION_SEND).apply {
                        type = saveMime
                        putExtra(Intent.EXTRA_STREAM, uri)
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                    startActivity(Intent.createChooser(send, "Paylaş"))
                    js("App.onSaved(true, null, null)")
                }
            }
        }

        /** Görünen sayfayı Android yazdırma ekranına gönderir ("PDF olarak kaydet" seçilebilir). */
        @JavascriptInterface
        fun print(name: String) = runOnUiThread {
            val pm = getSystemService(PRINT_SERVICE) as PrintManager
            val attrs = PrintAttributes.Builder().setMediaSize(PrintAttributes.MediaSize.ISO_A4).build()
            pm.print(name, web.createPrintDocumentAdapter(name), attrs)
        }

        @JavascriptInterface
        fun toast(msg: String) = runOnUiThread { Toast.makeText(this@MainActivity, msg, Toast.LENGTH_SHORT).show() }
    }
}
