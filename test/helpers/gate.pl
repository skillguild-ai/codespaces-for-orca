#!/usr/bin/perl
# Waits for "go\n" on fd 3, closes fd 3, then execs the target command directly
# without invoking a shell so the target keeps this PID and process group.
use strict;
use warnings;
use Errno qw(ENOENT);
use Fcntl qw(F_SETFD FD_CLOEXEC);

open(my $gate, '<&=3') or exit 125;
fcntl($gate, F_SETFD, FD_CLOEXEC) or exit 125;
my $word = <$gate>;
close $gate;
exit 125 unless defined $word && $word eq "go\n";
exit 125 unless @ARGV;

exec { $ARGV[0] } @ARGV;
exit($! == ENOENT ? 127 : 126);
