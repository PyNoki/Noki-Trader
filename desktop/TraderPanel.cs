using System;
using System.Drawing;
using System.Windows.Forms;

namespace TradeDashboard
{
    // The same modeless window shows the tray controls and the handoff between
    // processes during an update. All calls and callbacks run on the UI thread.
    internal sealed class TraderPanel : Form
    {
        static readonly Color Background = Color.FromArgb(12, 17, 22);
        static readonly Color Surface = Color.FromArgb(18, 26, 33);
        static readonly Color Mint = Color.FromArgb(119, 227, 186);
        static readonly Color Muted = Color.FromArgb(168, 189, 201);
        static readonly Color Ink = Color.FromArgb(9, 43, 34);
        readonly Font bodyFont = new Font("Segoe UI", 10);
        readonly Font titleFont = new Font("Segoe UI", 13, FontStyle.Bold);
        readonly Font buttonFont = new Font("Segoe UI Semibold", 10);
        readonly Label light, heading, detail, percent;
        readonly Button dashboard, update, dismiss;
        readonly CheckBox startup;
        readonly LinkLabel settings;
        readonly ProgressBar progress;
        readonly Panel summary;
        bool installing, blocked, settingCheck;

        internal event Action OpenRequested, CheckRequested, InstallRequested, TraySettingsRequested;
        internal event Action<bool> StartupCheckChanged;

        internal TraderPanel(string version, Icon icon)
        {
            SuspendLayout();
            Text = "Noki Trader";
            if (icon != null) Icon = icon;
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            ShowInTaskbar = true;
            DoubleBuffered = true;
            StartPosition = FormStartPosition.CenterScreen;
            AutoScaleDimensions = new SizeF(96, 96);
            AutoScaleMode = AutoScaleMode.Dpi;
            ClientSize = new Size(440, 228);
            BackColor = Background;
            ForeColor = Color.FromArgb(237, 243, 245);
            Font = bodyFont;

            summary = new Panel { Bounds = new Rectangle(0, 0, 440, 114), BackColor = Surface };
            Controls.Add(summary);
            light = Caption("●", 18, 12, 22, 34, titleFont, Mint);
            heading = Caption("", 42, 12, 283, 34, titleFont, ForeColor);
            Caption("v" + version, 324, 12, 96, 34, bodyFont, Muted).TextAlign = ContentAlignment.MiddleRight;
            detail = Caption("", 18, 48, 404, 56, bodyFont, Muted);
            detail.TextAlign = ContentAlignment.TopLeft;
            progress = new ProgressBar {
                Bounds = new Rectangle(20, 111, 400, 8),
                MarqueeAnimationSpeed = 35, AccessibleName = "Update progress"
            };
            summary.Controls.Add(progress);
            percent = Caption("", 357, 101, 63, 26, buttonFont, Mint);
            percent.TextAlign = ContentAlignment.MiddleRight;

            dashboard = Command("Open dashboard", 20, 130, 194);
            update = Command("Check for updates", 226, 130, 194);
            dismiss = Command("Close", 226, 130, 194);
            StyleButton(dismiss, true);
            dashboard.Click += delegate { if (OpenRequested != null) OpenRequested(); };
            update.Click += delegate {
                var action = installing ? InstallRequested : CheckRequested;
                if (action != null) action();
            };
            dismiss.Click += delegate { Close(); };

            startup = new CheckBox {
                Bounds = new Rectangle(20, 179, 262, 32),
                Text = "Check for updates on startup", ForeColor = Muted
            };
            startup.CheckedChanged += delegate {
                if (!settingCheck && StartupCheckChanged != null) StartupCheckChanged(startup.Checked);
            };
            settings = new LinkLabel {
                Bounds = new Rectangle(285, 179, 135, 32), Text = "Tray settings",
                TextAlign = ContentAlignment.MiddleRight, LinkColor = Mint, ActiveLinkColor = Color.White,
                LinkBehavior = LinkBehavior.HoverUnderline, TabStop = true
            };
            settings.LinkClicked += delegate { if (TraySettingsRequested != null) TraySettingsRequested(); };
            Controls.AddRange(new Control[] {startup, settings});
            Render("idle", null, null, -1);
            ResumeLayout(true);
        }

        Label Caption(string text, int x, int y, int width, int height, Font font, Color color)
        {
            var label = new Label {
                Bounds = new Rectangle(x, y, width, height), Text = text, Font = font, ForeColor = color,
                AutoEllipsis = true, UseMnemonic = false, TextAlign = ContentAlignment.MiddleLeft
            };
            summary.Controls.Add(label);
            return label;
        }

        Button Command(string text, int x, int y, int width)
        {
            var button = new Button {
                Bounds = new Rectangle(x, y, width, 40), Text = text, Font = buttonFont,
                FlatStyle = FlatStyle.Flat, Cursor = Cursors.Hand, UseMnemonic = false
            };
            Controls.Add(button);
            return button;
        }

        static void StyleButton(Button button, bool primary)
        {
            button.BackColor = primary ? Mint : Color.FromArgb(25, 36, 45);
            button.ForeColor = primary ? Ink : Color.White;
            button.FlatAppearance.BorderColor = primary ? Mint : Color.FromArgb(49, 64, 76);
            button.FlatAppearance.MouseOverBackColor = primary ? Color.FromArgb(154, 239, 206) : Color.FromArgb(39, 56, 70);
            button.FlatAppearance.MouseDownBackColor = primary ? Color.FromArgb(88, 211, 167) : Color.FromArgb(35, 49, 60);
        }

        internal void SetStartupCheck(bool value)
        {
            settingCheck = true;
            try { startup.Checked = value; }
            finally { settingCheck = false; }
        }

        internal void Present()
        {
            if (IsDisposed) return;
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            if (!Visible) Show();
            Activate();
            Update();
        }

        internal void Render(string status, string latest, string message, int value)
        {
            if (IsDisposed) return;
            bool hasRelease = !String.IsNullOrWhiteSpace(latest);
            if (status == "checked" && hasRelease) status = "available";
            string title, explanation;
            switch (status)
            {
                case "waiting":
                    title = "Waiting for Windows";
                    explanation = "The dashboard port is still closing. Noki Trader will retry automatically.";
                    break;
                case "starting":
                    title = "Starting dashboard";
                    explanation = "Your browser will open when the dashboard is ready.";
                    break;
                case "checking":
                    title = "Checking for updates";
                    explanation = "Looking for a newer release of Noki Trader on GitHub.";
                    break;
                case "available":
                    title = "Update available";
                    explanation = (hasRelease ? "Noki Trader v" + latest + " is ready. " : "") +
                        "Stop your searches before installing. The dashboard reopens after the update.";
                    break;
                case "confirming":
                    title = "Confirm update";
                    explanation = "Choose Yes to install the update, or No to keep your current version.";
                    break;
                case "downloading":
                    title = "Downloading update";
                    explanation = hasRelease ? "Downloading Noki Trader v" + latest + "." : "Downloading the latest release.";
                    break;
                case "verifying":
                    title = "Verifying download";
                    explanation = "Checking the downloaded file against the published release.";
                    break;
                case "installing":
                case "updating":
                    title = "Installing update";
                    explanation = "Noki Trader will restart and open your dashboard in the browser.";
                    break;
                case "updated":
                    title = "Update installed";
                    explanation = "The dashboard is ready. Refresh the browser connector if prompted.";
                    break;
                case "checked":
                    title = "You're up to date";
                    explanation = "Your dashboard is ready. Close this window to keep Noki Trader running in the system tray.";
                    break;
                case "blocked":
                    title = "Unable to start";
                    explanation = "The dashboard is unavailable. Close this window and try again.";
                    break;
                case "error":
                    title = "Update interrupted";
                    explanation = "Check your connection and try again.";
                    break;
                default:
                    title = "Dashboard ready";
                    explanation = "Open your watchlist in the browser. Closing this window keeps Noki Trader running in the system tray.";
                    break;
            }

            bool busy = status == "confirming" || status == "checking" || status == "downloading" || status == "verifying" ||
                status == "installing" || status == "updating" || status == "waiting" || status == "starting";
            blocked = status == "blocked";
            installing = status == "available" && hasRelease;
            SuspendLayout();
            heading.Text = title;
            detail.Text = String.IsNullOrWhiteSpace(message) ? explanation : message;
            light.ForeColor = blocked || status == "error" ? Color.FromArgb(254, 152, 143) :
                status == "waiting" ? Color.FromArgb(235, 187, 117) : busy ? Color.FromArgb(135, 189, 255) : Mint;
            progress.Visible = busy;
            percent.Visible = busy && value >= 0;
            progress.Width = (value >= 0 ? percent.Left : percent.Right) - progress.Left;
            progress.Style = busy && value < 0 ? ProgressBarStyle.Marquee : ProgressBarStyle.Continuous;
            if (value >= 0) {
                progress.Value = Math.Min(value, 100);
                percent.Text = progress.Value + "%";
            }

            // Derive collapsed heights from the DPI-scaled control bounds.
            int gap = dashboard.Left;
            summary.Height = busy ? percent.Bottom + gap / 2 : detail.Bottom + gap / 2;
            dashboard.Visible = update.Visible = startup.Visible = settings.Visible = !busy && !blocked;
            dismiss.Visible = blocked;
            update.Text = installing ? "Install & restart" : "Check for updates";
            StyleButton(dashboard, !installing);
            StyleButton(update, installing);
            int height = busy ? summary.Bottom : blocked ? dismiss.Bottom + gap : settings.Bottom + gap;
            if (ClientSize.Height != height) ClientSize = new Size(ClientSize.Width, height);
            ResumeLayout(true);
            if (Visible) Update();
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (!blocked && e.CloseReason == CloseReason.UserClosing) {
                e.Cancel = true;
                Hide();
            }
            base.OnFormClosing(e);
        }

        protected override void OnResize(EventArgs e)
        {
            base.OnResize(e);
            if (!blocked && WindowState == FormWindowState.Minimized) Hide();
        }

        protected override void Dispose(bool disposing)
        {
            base.Dispose(disposing);
            if (disposing) {
                bodyFont.Dispose();
                titleFont.Dispose();
                buttonFont.Dispose();
            }
        }
    }
}
