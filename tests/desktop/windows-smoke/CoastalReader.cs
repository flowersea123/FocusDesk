// A synthetic document with a window title independent of its printed text.
using System;
using System.Drawing;
using System.Windows.Forms;

sealed class CoastalReader : Form {
    [STAThread]
    static void Main() {
        Application.EnableVisualStyles();
        Application.Run(new CoastalReader());
    }
    CoastalReader() {
        Text = "Sample notebook viewer";
        ClientSize = new Size(980, 560);
        StartPosition = FormStartPosition.Manual;
        Location = new Point(12, 12);
        BackColor = Color.White;
    }
    protected override void OnPaint(PaintEventArgs e) {
        base.OnPaint(e);
        using (var small = new Font("Segoe UI", 14))
        using (var heading = new Font("Segoe UI", 24, FontStyle.Bold))
        using (var body = new Font("Segoe UI", 17)) {
            e.Graphics.DrawString("Coastal survey", small, Brushes.Black, 24, 18);
            e.Graphics.DrawString("Shoreline measurements", heading, Brushes.Black, 68, 126);
            e.Graphics.DrawString("The reference marker remains above the highest water line.", body, Brushes.Black, 68, 216);
            e.Graphics.DrawString("A second observer records the distance from the fixed marker.", body, Brushes.Black, 68, 266);
        }
    }
}
