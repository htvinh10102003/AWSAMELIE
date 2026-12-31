using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

namespace WmsNhanhInstaller
{
    internal static class Program
    {
        [STAThread]
        private static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new InstallerForm());
        }
    }

    internal sealed class ChromeProfile
    {
        public string DirectoryName { get; set; }
        public string DisplayName { get; set; }
        public string Email { get; set; }

        public override string ToString()
        {
            var label = string.IsNullOrWhiteSpace(DisplayName) ? DirectoryName : DisplayName;
            if (!string.IsNullOrWhiteSpace(Email) &&
                !string.Equals(label, Email, StringComparison.OrdinalIgnoreCase))
            {
                label += " — " + Email;
            }
            return label + "  (" + DirectoryName + ")";
        }
    }

    internal sealed class InstallerForm : Form
    {
        private const string ExtensionVersion = "__VERSION__";
        private const string ExtensionsUrl = "chrome://extensions";

        private static readonly Color Navy = Color.FromArgb(15, 23, 42);
        private static readonly Color Slate = Color.FromArgb(71, 85, 105);
        private static readonly Color Border = Color.FromArgb(226, 232, 240);
        private static readonly Color Emerald = Color.FromArgb(5, 150, 105);
        private static readonly Color EmeraldDark = Color.FromArgb(4, 120, 87);
        private static readonly Color Soft = Color.FromArgb(248, 250, 252);
        private static readonly Color SuccessBg = Color.FromArgb(236, 253, 245);
        private static readonly Color WarningBg = Color.FromArgb(255, 251, 235);

        private readonly string _targetDirectory = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "WMS", "NhanhExtension");
        private readonly string _chromeUserData = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Google", "Chrome", "User Data");

        private ComboBox _profileBox;
        private Button _installButton;
        private Button _openButton;
        private Button _refreshButton;
        private ProgressBar _progress;
        private Label _statusLabel;
        private Label _installedLabel;
        private Panel _statusPanel;
        private string _chromePath;
        private bool _installing;

        public InstallerForm()
        {
            Text = "Cài đặt WMS - Nhanh link";
            // Keep the whole installer, including the action row, visible on
            // 1366x768 laptops and Windows display scaling. The footer is
            // docked separately below, so buttons can never fall off-screen.
            ClientSize = new Size(760, 548);
            MinimumSize = new Size(700, 520);
            AutoScaleMode = AutoScaleMode.Dpi;
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            BackColor = Color.White;
            Font = new Font("Segoe UI", 10F, FontStyle.Regular, GraphicsUnit.Point);
            Icon = LoadEmbeddedIcon();

            BuildLayout();
            RefreshEnvironment();
        }

        private void BuildLayout()
        {
            var root = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                ColumnCount = 1,
                RowCount = 3,
                Margin = Padding.Empty,
                Padding = Padding.Empty,
            };
            root.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100F));
            root.RowStyles.Add(new RowStyle(SizeType.Absolute, 92F));
            root.RowStyles.Add(new RowStyle(SizeType.Percent, 100F));
            root.RowStyles.Add(new RowStyle(SizeType.Absolute, 68F));
            Controls.Add(root);

            var header = new Panel
            {
                Dock = DockStyle.Fill,
                BackColor = Navy,
                Margin = Padding.Empty,
            };
            root.Controls.Add(header, 0, 0);

            var logo = new PictureBox
            {
                Location = new Point(28, 16),
                Size = new Size(60, 60),
                SizeMode = PictureBoxSizeMode.Zoom,
                Image = LoadEmbeddedImage(),
                BackColor = Color.Transparent,
            };
            header.Controls.Add(logo);

            header.Controls.Add(new Label
            {
                Text = "WMS - Nhanh link",
                Location = new Point(104, 14),
                Size = new Size(430, 38),
                ForeColor = Color.White,
                Font = new Font("Segoe UI", 22F, FontStyle.Bold),
            });
            header.Controls.Add(new Label
            {
                Text = "Bộ cài extension cho PC chính chủ  •  Phiên bản " + ExtensionVersion,
                Location = new Point(106, 54),
                Size = new Size(520, 26),
                ForeColor = Color.FromArgb(203, 213, 225),
                Font = new Font("Segoe UI", 10.5F),
            });
            header.Controls.Add(new Label
            {
                Text = "Vinh Studio",
                Location = new Point(620, 30),
                Size = new Size(112, 28),
                TextAlign = ContentAlignment.MiddleRight,
                ForeColor = Color.FromArgb(148, 163, 184),
                Font = new Font("Segoe UI", 10F, FontStyle.Bold),
            });

            var content = new Panel
            {
                Dock = DockStyle.Fill,
                Margin = Padding.Empty,
                BackColor = Color.White,
                AutoScroll = true,
            };
            root.Controls.Add(content, 0, 1);

            content.Controls.Add(new Label
            {
                Text = "1. Chọn đúng người dùng Chrome",
                Location = new Point(28, 18),
                Size = new Size(520, 28),
                ForeColor = Navy,
                Font = new Font("Segoe UI", 13F, FontStyle.Bold),
            });
            content.Controls.Add(new Label
            {
                Text = "Chọn profile Chrome đang đăng nhập WMS và Nhanh của bạn. Bộ cài sẽ mở trang extension đúng profile này.",
                Location = new Point(28, 47),
                Size = new Size(680, 34),
                ForeColor = Slate,
                Font = new Font("Segoe UI", 10F),
            });

            _profileBox = new ComboBox
            {
                Location = new Point(28, 86),
                Size = new Size(580, 36),
                DropDownStyle = ComboBoxStyle.DropDownList,
                Font = new Font("Segoe UI", 11F),
                IntegralHeight = false,
                DropDownHeight = 220,
            };
            _profileBox.Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right;
            content.Controls.Add(_profileBox);

            _refreshButton = MakeButton("Làm mới", false);
            _refreshButton.Location = new Point(644, 104);
            _refreshButton.Size = new Size(104, 36);
            _refreshButton.Anchor = AnchorStyles.Top | AnchorStyles.Right;
            _refreshButton.Click += delegate { RefreshEnvironment(); };
            content.Controls.Add(_refreshButton);

            var steps = new Panel
            {
                Location = new Point(28, 138),
                Size = new Size(696, 128),
                BackColor = Soft,
                BorderStyle = BorderStyle.FixedSingle,
            };
            steps.Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right;
            content.Controls.Add(steps);
            steps.Controls.Add(new Label
            {
                Text = "2. Cài đặt hoặc cập nhật",
                Location = new Point(20, 16),
                Size = new Size(500, 28),
                ForeColor = Navy,
                Font = new Font("Segoe UI", 12.5F, FontStyle.Bold),
            });
            steps.Controls.Add(new Label
            {
                Text =
                    "• Cài mới: Chrome mở trang extension, bật Developer mode rồi chọn Load unpacked và dán đường dẫn đã được bộ cài sao chép.\r\n" +
                    "• Cập nhật: chỉ bấm Reload trên thẻ WMS - Nhanh link. Không xóa extension để giữ nguyên ghép PC.\r\n" +
                    "• Sau đó quay lại WMS, vào Xử lý đơn hoàn và bấm Ghép PC.",
                Location = new Point(20, 50),
                Size = new Size(672, 78),
                ForeColor = Slate,
                Font = new Font("Segoe UI", 9.5F),
            });

            _installedLabel = new Label
            {
                Location = new Point(28, 276),
                Size = new Size(696, 24),
                ForeColor = Slate,
                Font = new Font("Segoe UI", 9.5F),
            };
            _installedLabel.Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right;
            content.Controls.Add(_installedLabel);

            _progress = new ProgressBar
            {
                Location = new Point(28, 304),
                Size = new Size(696, 8),
                Minimum = 0,
                Maximum = 100,
                Value = 0,
                Visible = false,
            };
            _progress.Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right;
            content.Controls.Add(_progress);

            _statusPanel = new Panel
            {
                Location = new Point(28, 316),
                Size = new Size(696, 48),
                BackColor = Soft,
                BorderStyle = BorderStyle.FixedSingle,
            };
            _statusPanel.Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right;
            content.Controls.Add(_statusPanel);
            _statusLabel = new Label
            {
                Dock = DockStyle.Fill,
                Padding = new Padding(16, 7, 16, 7),
                TextAlign = ContentAlignment.MiddleLeft,
                ForeColor = Slate,
                Font = new Font("Segoe UI", 9.5F, FontStyle.Bold),
            };
            _statusPanel.Controls.Add(_statusLabel);

            var footer = new Panel
            {
                Dock = DockStyle.Fill,
                Margin = Padding.Empty,
                BackColor = Color.White,
            };
            root.Controls.Add(footer, 0, 2);

            var closeButton = MakeButton("Đóng", false);
            closeButton.Location = new Point(28, 10);
            closeButton.Size = new Size(96, 44);
            closeButton.Anchor = AnchorStyles.Top | AnchorStyles.Left;
            closeButton.Click += delegate { Close(); };
            footer.Controls.Add(closeButton);

            _openButton = MakeButton("Mở trang extension", false);
            _openButton.Location = new Point(372, 10);
            _openButton.Size = new Size(176, 44);
            _openButton.Anchor = AnchorStyles.Top | AnchorStyles.Right;
            _openButton.Click += delegate { OpenExtensionsPage(); };
            footer.Controls.Add(_openButton);

            _installButton = MakeButton("Cài đặt / Cập nhật", true);
            _installButton.Location = new Point(560, 10);
            _installButton.Size = new Size(172, 44);
            _installButton.Anchor = AnchorStyles.Top | AnchorStyles.Right;
            _installButton.Click += async delegate { await InstallAsync(); };
            footer.Controls.Add(_installButton);
            AcceptButton = _installButton;
        }

        private Button MakeButton(string text, bool primary)
        {
            var button = new Button
            {
                Text = text,
                FlatStyle = FlatStyle.Flat,
                Cursor = Cursors.Hand,
                Font = new Font("Segoe UI", 10F, FontStyle.Bold),
                BackColor = primary ? Emerald : Color.White,
                ForeColor = primary ? Color.White : Navy,
                UseVisualStyleBackColor = false,
            };
            button.FlatAppearance.BorderColor = primary ? EmeraldDark : Border;
            button.FlatAppearance.BorderSize = 1;
            button.FlatAppearance.MouseOverBackColor = primary ? EmeraldDark : Soft;
            return button;
        }

        private void RefreshEnvironment()
        {
            if (_installing) return;
            _chromePath = FindChromePath();
            var selectedDirectory = (_profileBox.SelectedItem as ChromeProfile)?.DirectoryName;
            var profiles = ReadChromeProfiles();

            _profileBox.BeginUpdate();
            _profileBox.Items.Clear();
            foreach (var profile in profiles) _profileBox.Items.Add(profile);
            _profileBox.EndUpdate();

            var selectedIndex = profiles.FindIndex(p =>
                string.Equals(p.DirectoryName, selectedDirectory, StringComparison.OrdinalIgnoreCase));
            if (selectedIndex < 0 && profiles.Count > 0) selectedIndex = 0;
            _profileBox.SelectedIndex = selectedIndex;

            var installedVersion = ReadInstalledVersion();
            _installedLabel.Text = installedVersion == null
                ? "Extension sẽ được cài vào: " + _targetDirectory
                : "Đang có extension v" + installedVersion + " tại: " + _targetDirectory;

            if (_chromePath == null)
            {
                SetStatus("Chưa tìm thấy Google Chrome trên máy này. Cài Chrome trước rồi bấm Làm mới.", WarningBg);
            }
            else if (profiles.Count == 0)
            {
                SetStatus("Chưa đọc được người dùng Chrome. Mở Chrome một lần, tạo/đăng nhập profile rồi bấm Làm mới.", WarningBg);
            }
            else
            {
                SetStatus("Sẵn sàng. Chọn đúng người dùng Chrome rồi bấm Cài đặt / Cập nhật.", Soft);
            }
            UpdateButtons();
        }

        private void UpdateButtons()
        {
            var ready = !_installing && _chromePath != null && _profileBox.SelectedItem is ChromeProfile;
            _installButton.Enabled = ready;
            _openButton.Enabled = ready;
            _profileBox.Enabled = !_installing;
            _refreshButton.Enabled = !_installing;
        }

        private async Task InstallAsync()
        {
            var profile = _profileBox.SelectedItem as ChromeProfile;
            if (profile == null || _chromePath == null) return;

            _installing = true;
            _progress.Value = 0;
            _progress.Visible = true;
            _statusPanel.Top = 316;
            SetStatus("Đang cài extension v" + ExtensionVersion + " cho " + profile + "...", Soft);
            UpdateButtons();

            try
            {
                var progress = new Progress<int>(value => { _progress.Value = Math.Max(0, Math.Min(100, value)); });
                await Task.Run(() => ExtractExtension(progress));
                Clipboard.SetText(_targetDirectory);
                _progress.Value = 100;
                SetStatus(
                    "Cài xong. Đang mở trang extension đúng người dùng Chrome đã chọn; đường dẫn cài đặt đã được sao chép.",
                    SuccessBg);
                OpenExtensionsPage();
            }
            catch (Exception ex)
            {
                SetStatus("Cài đặt chưa thành công. Kiểm tra quyền ghi thư mục rồi thử lại.", WarningBg);
                MessageBox.Show(
                    this,
                    "Không cài được extension.\r\n\r\n" + ex.Message +
                    "\r\n\r\nHãy chụp màn hình này gửi quản trị nếu vẫn lỗi.",
                    "WMS - Nhanh link",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
            }
            finally
            {
                _installing = false;
                _progress.Visible = false;
                _statusPanel.Top = 316;
                _installedLabel.Text = "Đang có extension v" + (ReadInstalledVersion() ?? ExtensionVersion) +
                                       " tại: " + _targetDirectory;
                UpdateButtons();
            }
        }

        private void ExtractExtension(IProgress<int> progress)
        {
            Directory.CreateDirectory(_targetDirectory);
            var assembly = Assembly.GetExecutingAssembly();
            using (var stream = assembly.GetManifestResourceStream("extension.zip"))
            {
                if (stream == null) throw new InvalidOperationException("Bộ cài thiếu gói extension.");
                using (var archive = new ZipArchive(stream, ZipArchiveMode.Read))
                {
                    var files = archive.Entries.Where(e => !string.IsNullOrEmpty(e.Name)).ToList();
                    for (var i = 0; i < files.Count; i++)
                    {
                        var entry = files[i];
                        var destination = SafeDestination(_targetDirectory, entry.FullName);
                        Directory.CreateDirectory(Path.GetDirectoryName(destination));
                        using (var input = entry.Open())
                        using (var output = new FileStream(destination, FileMode.Create, FileAccess.Write, FileShare.None))
                        {
                            input.CopyTo(output);
                        }
                        progress.Report((i + 1) * 100 / Math.Max(1, files.Count));
                    }
                }
            }
        }

        private static string SafeDestination(string root, string entryName)
        {
            var normalized = entryName.Replace('/', Path.DirectorySeparatorChar);
            var destination = Path.GetFullPath(Path.Combine(root, normalized));
            var fullRoot = Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            if (!destination.StartsWith(fullRoot, StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidOperationException("Gói extension chứa đường dẫn không hợp lệ.");
            }
            return destination;
        }

        private void OpenExtensionsPage()
        {
            var profile = _profileBox.SelectedItem as ChromeProfile;
            if (profile == null || _chromePath == null) return;
            try
            {
                Clipboard.SetText(_targetDirectory);
                var arguments = "--profile-directory=\"" + profile.DirectoryName.Replace("\"", "") +
                                "\" --new-window " + ExtensionsUrl;
                Process.Start(new ProcessStartInfo
                {
                    FileName = _chromePath,
                    Arguments = arguments,
                    UseShellExecute = true,
                });
                SetStatus(
                    "Đã mở chrome://extensions cho " + profile +
                    ". Cài mới: Load unpacked và dán đường dẫn đã sao chép. Cập nhật: bấm Reload.",
                    SuccessBg);
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    this,
                    "Không mở được trang extension trong Chrome.\r\n\r\n" + ex.Message,
                    "WMS - Nhanh link",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
            }
        }

        private List<ChromeProfile> ReadChromeProfiles()
        {
            var byDirectory = new Dictionary<string, ChromeProfile>(StringComparer.OrdinalIgnoreCase);
            try
            {
                var localStatePath = Path.Combine(_chromeUserData, "Local State");
                if (File.Exists(localStatePath))
                {
                    var serializer = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
                    var root = serializer.DeserializeObject(File.ReadAllText(localStatePath, Encoding.UTF8))
                        as Dictionary<string, object>;
                    var profile = GetDictionary(root, "profile");
                    var infoCache = GetDictionary(profile, "info_cache");
                    if (infoCache != null)
                    {
                        foreach (var pair in infoCache)
                        {
                            var info = pair.Value as Dictionary<string, object>;
                            if (info == null) continue;
                            var directory = pair.Key;
                            if (!Directory.Exists(Path.Combine(_chromeUserData, directory))) continue;
                            byDirectory[directory] = new ChromeProfile
                            {
                                DirectoryName = directory,
                                DisplayName = FirstText(info, "name", "gaia_name", "shortcut_name"),
                                Email = FirstText(info, "user_name", "email"),
                            };
                        }
                    }
                }
            }
            catch
            {
                // Fall through to directory discovery below.
            }

            if (Directory.Exists(_chromeUserData))
            {
                foreach (var path in Directory.GetDirectories(_chromeUserData))
                {
                    var directory = Path.GetFileName(path);
                    if (!IsProfileDirectory(directory) || byDirectory.ContainsKey(directory)) continue;
                    byDirectory[directory] = new ChromeProfile
                    {
                        DirectoryName = directory,
                        DisplayName = directory == "Default" ? "Người dùng chính" : directory,
                    };
                }
            }

            return byDirectory.Values
                .OrderBy(p => ProfileSortKey(p.DirectoryName))
                .ThenBy(p => p.DirectoryName, StringComparer.OrdinalIgnoreCase)
                .ToList();
        }

        private static bool IsProfileDirectory(string directory)
        {
            return string.Equals(directory, "Default", StringComparison.OrdinalIgnoreCase) ||
                   Regex.IsMatch(directory ?? string.Empty, @"^Profile \d+$", RegexOptions.IgnoreCase);
        }

        private static int ProfileSortKey(string directory)
        {
            if (string.Equals(directory, "Default", StringComparison.OrdinalIgnoreCase)) return 0;
            var match = Regex.Match(directory ?? string.Empty, @"^Profile (\d+)$", RegexOptions.IgnoreCase);
            int number;
            return match.Success && int.TryParse(match.Groups[1].Value, out number) ? number : 9999;
        }

        private static Dictionary<string, object> GetDictionary(
            Dictionary<string, object> parent, string key)
        {
            if (parent == null) return null;
            object value;
            return parent.TryGetValue(key, out value) ? value as Dictionary<string, object> : null;
        }

        private static string FirstText(Dictionary<string, object> values, params string[] keys)
        {
            foreach (var key in keys)
            {
                object value;
                if (values.TryGetValue(key, out value) && value != null)
                {
                    var text = Convert.ToString(value).Trim();
                    if (text.Length > 0) return text;
                }
            }
            return null;
        }

        private string ReadInstalledVersion()
        {
            try
            {
                var manifest = Path.Combine(_targetDirectory, "manifest.json");
                if (!File.Exists(manifest)) return null;
                var match = Regex.Match(
                    File.ReadAllText(manifest, Encoding.UTF8),
                    "\"version\"\\s*:\\s*\"([^\"]+)\"");
                return match.Success ? match.Groups[1].Value : null;
            }
            catch
            {
                return null;
            }
        }

        private static string FindChromePath()
        {
            foreach (var hive in new[] { Registry.CurrentUser, Registry.LocalMachine })
            {
                try
                {
                    using (var key = hive.OpenSubKey(
                        @"Software\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe"))
                    {
                        var path = key == null ? null : Convert.ToString(key.GetValue(null));
                        if (!string.IsNullOrWhiteSpace(path) && File.Exists(path)) return path;
                    }
                }
                catch
                {
                    // Try known installation paths below.
                }
            }

            var candidates = new[]
            {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
                    "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
                    "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "Google", "Chrome", "Application", "chrome.exe"),
            };
            return candidates.FirstOrDefault(File.Exists);
        }

        private void SetStatus(string text, Color background)
        {
            _statusPanel.BackColor = background;
            _statusLabel.Text = text;
        }

        private static Image LoadEmbeddedImage()
        {
            try
            {
                var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("icon128.png");
                if (stream == null) return null;
                using (stream)
                using (var image = Image.FromStream(stream))
                {
                    return new Bitmap(image);
                }
            }
            catch
            {
                return null;
            }
        }

        private static Icon LoadEmbeddedIcon()
        {
            try
            {
                var image = LoadEmbeddedImage() as Bitmap;
                return image == null ? SystemIcons.Application : Icon.FromHandle(image.GetHicon());
            }
            catch
            {
                return SystemIcons.Application;
            }
        }
    }
}
