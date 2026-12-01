# Puente local al spooler de Windows. Entrada/salida JSON por stdin/stdout.
# Ningún nombre de impresora ni texto se interpreta como código PowerShell.
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$started = $false
try {
    $request = [Console]::In.ReadToEnd() | ConvertFrom-Json
    $fontScale = 1
    if ($null -ne $request.fontScale) { $fontScale = [double]$request.fontScale }
    if ([double]::IsNaN($fontScale) -or [double]::IsInfinity($fontScale) -or $fontScale -lt 0.5 -or $fontScale -gt 4) { throw 'Tamano de letra invalido' }
    if ($request.renderOnly -ne $true) {
        $printer = Get-Printer -Name $request.printerName -ErrorAction Stop
        # 0x80 offline; 0x2 error; 0x8 atasco; 0x10 sin papel; 0x1000 no disponible.
        if (([int]$printer.PrinterStatus -band 0x109A) -ne 0) {
            throw "La impresora no esta disponible: $($printer.PrinterStatus)"
        }
    }
    Add-Type -AssemblyName System.Drawing
    Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Drawing;
using System.Drawing.Text;
using System.IO;
using System.Runtime.InteropServices;

public static class RestaurantPrinter {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public class DocInfo {
        [MarshalAs(UnmanagedType.LPWStr)] public string Name = "Restaurante - ticket";
        [MarshalAs(UnmanagedType.LPWStr)] public string OutputFile = null;
        [MarshalAs(UnmanagedType.LPWStr)] public string DataType = "RAW";
    }
    [DllImport("winspool.drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern bool OpenPrinter(string name, out IntPtr handle, IntPtr defaults);
    [DllImport("winspool.drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern int StartDocPrinter(IntPtr handle, int level, [In] DocInfo info);
    [DllImport("winspool.drv", SetLastError = true)]
    public static extern bool WritePrinter(IntPtr handle, byte[] bytes, int count, out int written);
    [DllImport("winspool.drv", SetLastError = true)]
    public static extern bool EndDocPrinter(IntPtr handle);
    [DllImport("winspool.drv", SetLastError = true)]
    public static extern bool AbortPrinter(IntPtr handle);
    [DllImport("winspool.drv", SetLastError = true)]
    public static extern bool ClosePrinter(IntPtr handle);

    // 576 puntos imprimibles para rollo de 80 mm, 48 columnas.
    // Bandas pequeñas para no desbordar el búfer de la impresora.
    public static byte[] Render(string[] lines, double scale, int[] largeLines) {
        // El límite es en puntos, no en líneas: ampliar la letra no amplía cada bloque.
        // Algunas POS80 no admiten bloques raster altos aunque Windows los acepte.
        using (var stream = new MemoryStream())
        using (var format = (StringFormat)StringFormat.GenericTypographic.Clone()) {
            stream.Write(new byte[] { 27, 64, 27, 97, 0 }, 0, 5);
            for (int start = 0; start < lines.Length;) {
                bool large = Array.IndexOf(largeLines, start) >= 0;
                // El encabezado fijo es ASCII: usar texto nativo evita enviar su imagen raster.
                if (large && (lines[start] == "COMANDA DE COCINA" || lines[start] == "COMANDA COCINA" || lines[start] == "*** BARMAN ***" || lines[start] == "EMMA RESTAURANT")) {
                    byte[] heading = System.Text.Encoding.ASCII.GetBytes(lines[start] + "\n");
                    stream.Write(new byte[] { 27, 33, 48 }, 0, 3);
                    stream.Write(heading, 0, heading.Length);
                    stream.Write(new byte[] { 27, 33, 0 }, 0, 3);
                    start++;
                    continue;
                }
                double lineScale = large ? Math.Max(scale, 2) : scale;
                int lineHeight = (int)Math.Ceiling(26 * lineScale);
                int count = 1;
                while (start + count < lines.Length && count < Math.Max(1, 128 / lineHeight)
                    && (Array.IndexOf(largeLines, start + count) >= 0) == large) count++;
                int height = count * lineHeight;
                using (var font = new Font("Consolas", (float)(20 * lineScale), FontStyle.Regular, GraphicsUnit.Pixel))
                using (var bitmap = new Bitmap(576, height)) {
                    using (var graphics = Graphics.FromImage(bitmap)) {
                        graphics.Clear(Color.White);
                        graphics.TextRenderingHint = TextRenderingHint.SingleBitPerPixelGridFit;
                        for (int i = 0; i < count; i++)
                            graphics.DrawString(lines[start + i], font, Brushes.Black, 0, i * lineHeight, format);
                    }
                    byte[] pixels = new byte[72 * height];
                    for (int y = 0; y < height; y++)
                        for (int x = 0; x < 576; x++)
                            if (bitmap.GetPixel(x, y).R < 128)
                                pixels[y * 72 + x / 8] |= (byte)(128 >> (x % 8));
                    // Limitar también el tamaño en bytes ayuda a impresoras con búfer pequeño.
                    for (int row = 0; row < height; row += 24) {
                        int bandHeight = Math.Min(24, height - row);
                        byte[] command = { 29, 118, 48, 0, 72, 0, (byte)bandHeight, 0 };
                        stream.Write(command, 0, command.Length);
                        stream.Write(pixels, row * 72, bandHeight * 72);
                    }
                }
                start += count;
            }
            // Avance y corte parcial; no se envían órdenes de apertura de cajón.
            byte[] ending = { 27, 100, 4, 29, 86, 1 };
            stream.Write(ending, 0, ending.Length);
            return stream.ToArray();
        }
    }
}
'@
    [int[]]$largeLines = @()
    if ($null -ne $request.largeLines) { $largeLines = [int[]]$request.largeLines }
    $bytes = [RestaurantPrinter]::Render([string[]]$request.lines, $fontScale, $largeLines)
    if ($request.renderOnly -eq $true) {
        @{ ok = $true; data = [Convert]::ToBase64String($bytes) } | ConvertTo-Json -Compress
        exit 0
    }
    $handle = [IntPtr]::Zero
    if (-not [RestaurantPrinter]::OpenPrinter($request.printerName, [ref]$handle, [IntPtr]::Zero)) {
        throw [ComponentModel.Win32Exception]::new([Runtime.InteropServices.Marshal]::GetLastWin32Error())
    }
    try {
        # Desde este punto, cualquier interrupción se considera incierta por precaución.
        $started = $true
        $jobId = [RestaurantPrinter]::StartDocPrinter($handle, 1, [RestaurantPrinter+DocInfo]::new())
        if ($jobId -eq 0) {
            $started = $false
            throw [ComponentModel.Win32Exception]::new([Runtime.InteropServices.Marshal]::GetLastWin32Error())
        }
        $written = 0
        if (-not [RestaurantPrinter]::WritePrinter($handle, $bytes, $bytes.Length, [ref]$written) -or $written -ne $bytes.Length) {
            throw "Windows no recibio todos los bytes del ticket"
        }
        if (-not [RestaurantPrinter]::EndDocPrinter($handle)) {
            throw [ComponentModel.Win32Exception]::new([Runtime.InteropServices.Marshal]::GetLastWin32Error())
        }
        @{ ok = $true; jobId = $jobId; bytes = $written } | ConvertTo-Json -Compress
    } catch {
        if ($started) { [void][RestaurantPrinter]::AbortPrinter($handle) }
        throw
    } finally {
        [void][RestaurantPrinter]::ClosePrinter($handle)
    }
} catch {
    @{ ok = $false; definitelyNotPrinted = (-not $started); message = $_.Exception.Message } | ConvertTo-Json -Compress
    exit 1
}
